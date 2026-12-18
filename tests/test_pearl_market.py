"""Synthetic PearlFortune responses only. No pool, wallet or controller access."""
import asyncio
from datetime import datetime, timezone
import json
from threading import Event

from fastapi.testclient import TestClient
import pytest

from controller_test_support import auth, controller_settings_kwargs, create_user, login
from server import pearl_market as pearl
from server.config import Settings
from server.main import create_app


URL = "/api/market/pearl/metrics"
NOW = 1_800_000_000


@pytest.fixture
def sources(monkeypatch):
    clock = [0]
    monkeypatch.setattr(pearl, "monotonic", lambda: clock[0])
    monkeypatch.setattr(pearl, "time", lambda: NOW + clock[0])
    calls = []
    payloads = {
        pearl._SUMMARY: {
            "chain": "pearl", "generated_at": NOW, "top_miners": [{"name": "private-test"}],
            "pool_stats": {"rolling_stats": [
                {"hours": 0, "yield": 2.5e-9, "theoretical_yield": 3e-9},
                {"hours": 1, "yield": 0, "theoretical_yield": 5e-9},
                {"hours": 8, "yield": 3e-9, "subsidy_yield": 0, "theoretical_yield": 2e-9},
                {"hours": 24, "yield": 4e-9, "subsidy_yield": 6e-9},
            ]},
        },
        pearl._FEES: {"chain": "pearl", "pool_fee_rate": 0.02, "pps_fee_rate": 0.04},
        pearl._FX: {"usd_cny_rate": 6.75, "usd_cny_rate_updated_at": NOW - 90},
    }

    class Connection:
        status = 200

        def __init__(self, host, timeout):
            assert host == "pearlfortune.org" and 0 < timeout <= 5

        def request(self, method, path, headers):
            assert method == "GET" and headers == {"Accept": "application/json"}
            assert path in payloads
            calls.append(path)
            self.path = path

        def getresponse(self):
            return self

        def read(self, limit):
            assert limit == pearl._BODY_LIMIT + 1
            value = payloads[self.path]
            if isinstance(value, Exception):
                raise value
            if isinstance(value, bytes):
                return value[:limit]
            return json.dumps({"data": value}).encode()

        def close(self):
            pass

    monkeypatch.setattr(pearl, "HTTPSConnection", Connection)
    return payloads, clock, calls


def test_authenticated_metrics_keep_only_public_inputs(tmp_path, sources):
    _, _, calls = sources
    settings = Settings(**controller_settings_kwargs(tmp_path))
    with TestClient(create_app(settings)) as client:
        assert client.get(URL).status_code == 401
        assert not calls
        admin = login(client, settings.admin_username, settings.admin_password)
        headers = auth(create_user(client, admin, "earnings-reader", "viewer"))
        response = client.get(URL, params={"owner": "test-private-name"}, headers=headers)
        assert response.status_code == 200
        assert "no-store" in response.headers["Cache-Control"]
        body = response.json()
        assert client.get(URL, headers=headers).json() == body
        assert datetime.fromisoformat(body.pop("fetched_at")).tzinfo == timezone.utc
        assert body == {
            "fees": {"pplns": 0.02, "pps": 0.04},
            "usd_cny": 6.75, "stale": False,
            "yields": {
                "0": {"pplns": 2.5, "pps": 2.5},
                "1": {"pplns": 0, "pps": 5},
                "8": {"pplns": 3, "pps": 0},
                "24": {"pplns": 4, "pps": 6},
            },
        }
        assert sorted(calls) == sorted([
            "/pearl/api/v1/summary?hours=24&tz_offset_min=480",
            "/pearl/api/v1/stats/pool-fee-rate", "/pearl/api/v1/market/fx",
        ])


def test_incomplete_duplicate_invalid_and_zero_yields():
    values = pearl._yields({"pool_stats": {"rolling_stats": [
        {"hours": 0, "yield": 5e-9, "share_statistics": {"complete": False}},
        {"hours": 1, "yield": 0, "share_statistics": {"complete": False}, "economics_zero_filled": True},
        {"hours": 8, "yield": 1e-9}, {"hours": 8, "yield": 2e-9},
        {"hours": 24, "yield": -1, "subsidy_yield": True, "theoretical_yield": 8},
    ]}})
    assert values["1"] == {"pplns": 0, "pps": None}
    for window in ("0", "8", "24"):
        assert values[window] == {"pplns": None, "pps": None}


@pytest.mark.parametrize("source,bad", [
    (pearl._SUMMARY, b"bad json"), (pearl._SUMMARY, b" " * (pearl._BODY_LIMIT + 1)),
    (pearl._SUMMARY, {"chain": "other", "generated_at": NOW, "pool_stats": {"rolling_stats": [{"hours": 0, "yield": 1}]}}),
    (pearl._SUMMARY, {"chain": "pearl", "generated_at": NOW - 301, "pool_stats": {"rolling_stats": [{"hours": 0, "yield": 1}]}}),
    (pearl._FEES, {"chain": "pearl", "pool_fee_rate": True, "pps_fee_rate": 4}),
    (pearl._FEES, {"chain": "pearl", "pool_fee_rate": float("nan"), "pps_fee_rate": -0.01}),
    (pearl._FEES, OSError("synthetic error")),
])
def test_unavailable_inputs(sources, source, bad):
    sources[0][source] = bad
    market = pearl.PearlMarket()
    try:
        with pytest.raises(pearl.PearlUnavailable):
            asyncio.run(market.metrics())
    finally:
        market.close()


def test_fx_can_fail_without_hiding_prl_and_old_data_expires(sources):
    payloads, clock, calls = sources
    payloads[pearl._FX]["usd_cny_rate_updated_at"] = NOW - 86401
    payloads[pearl._FEES] = {"chain": "pearl", "pool_fee_rate": 0}

    async def exercise():
        market = pearl.PearlMarket()
        try:
            first = await market.metrics()
            assert first["usd_cny"] is None and not first["stale"]
            assert first["fees"] == {"pplns": 0, "pps": None}
            payloads[pearl._FX] = TimeoutError()
            payloads[pearl._SUMMARY] = TimeoutError()
            clock[0] = 61
            fallback = await market.metrics()
            assert fallback["stale"] and fallback["yields"] == first["yields"]
            assert fallback["usd_cny"] is None
            clock[0] = 65
            assert await market.metrics() == fallback
            assert len(calls) == 6
            clock[0] = 300
            with pytest.raises(pearl.PearlUnavailable):
                await market.metrics()
        finally:
            market.close()

    asyncio.run(exercise())


def test_concurrent_requests_share_fetch_and_survive_one_cancellation(sources, monkeypatch):
    entered, release = Event(), Event()
    fetch = pearl._fetch

    def stalled(path):
        if path == pearl._SUMMARY:
            entered.set()
            assert release.wait(timeout=3)
        return fetch(path)

    monkeypatch.setattr(pearl, "_fetch", stalled)

    async def exercise():
        market = pearl.PearlMarket()
        try:
            first = asyncio.create_task(market.metrics())
            assert await asyncio.to_thread(entered.wait, 2)
            other = asyncio.create_task(market.metrics())
            await asyncio.sleep(0)
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
            release.set()
            assert (await other)["usd_cny"] == 6.75
            assert sorted(sources[2]) == sorted(pearl._PATHS)
        finally:
            release.set()
            market.close()

    asyncio.run(exercise())
