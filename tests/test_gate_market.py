"""Gate spot quotes with local HTTP stubs only."""
import asyncio
from datetime import datetime, timezone
import json
from threading import Event
from unittest.mock import Mock

from fastapi.testclient import TestClient
import pytest

from controller_test_support import auth, controller_settings_kwargs, create_user, login
from server import gate_market as gate
from server.config import Settings
from server.main import create_app


URL = "/api/market/gate/spot"
ROW = {
    "currency_pair": "PEARL_USDT",
    "last": "1.234500",
    "highest_bid": "1.23449999",
    "lowest_ask": "1.23450001",
}


@pytest.fixture
def https(monkeypatch):
    connect = Mock()
    monkeypatch.setattr(gate, "HTTPSConnection", connect)
    response = connect.return_value.getresponse.return_value
    response.status = 200
    response.read.return_value = json.dumps([{**ROW, "volume": "78"}]).encode()
    return connect, response


def test_gate_route_requires_login_and_keeps_session_local(tmp_path, https):
    connect, response = https
    settings = Settings(**controller_settings_kwargs(tmp_path))
    with TestClient(create_app(settings)) as client:
        assert client.get(URL).status_code == 401
        admin = login(client, settings.admin_username, settings.admin_password)
        headers = auth(create_user(client, admin, "market-reader", "viewer"))
        for pair in ("", "BTC", "BTC_USDT_X", "_USDT", "A" * 25 + "_ETH", "X/USDT", "X_B&tag=1", "é_USDT"):
            assert client.get(URL, params={"currency_pair": pair}, headers=headers).status_code == 422
        connect.assert_not_called()
        result = client.get(URL, headers=headers)
        assert result.status_code == 200
        assert "no-store" in result.headers["Cache-Control"]
        ticker = result.json()
        timestamp = ticker.pop("fetched_at")
        assert datetime.fromisoformat(timestamp).tzinfo == timezone.utc
        assert ticker == {**ROW, "stale": False}
        assert client.get(URL, params={"currency_pair": "pearl_usdt"}, headers=headers).json() == result.json()
        connect.assert_called_once_with("api.gateio.ws", timeout=3)
        connect.return_value.request.assert_called_once_with(
            "GET", "/api/v4/spot/tickers?currency_pair=PEARL_USDT", headers={"Accept": "application/json"}
        )
        response.read.assert_called_once_with(gate._BODY_LIMIT + 1)
        connect.return_value.close.assert_called_once()
        response.status = 400
        response.read.return_value = b'{"label":"INVALID_CURRENCY","message":"test-only detail"}'
        for _ in range(2):
            invalid = client.get(URL, params={"currency_pair": "UNLISTED_USDT"}, headers=headers)
            assert invalid.status_code == 404 and "test-only detail" not in invalid.text
        assert connect.call_count == 2
        response.status = 429
        unavailable = client.get(URL, params={"currency_pair": "ETH_BTC"}, headers=headers)
        assert unavailable.status_code == 503
        assert "1.2345" not in unavailable.text


def test_market_cache_preserves_price_age_and_recovers(monkeypatch, https):
    connect, response = https
    clock = 0
    monkeypatch.setattr(gate, "monotonic", lambda: clock)

    async def test_quotes():
        nonlocal clock
        market = gate.GateMarket()
        try:
            initial = await market.quote("PEARL_USDT")
            response.read.side_effect = TimeoutError
            clock = 5
            assert await market.quote("PEARL_USDT") == {**initial, "stale": True}
            clock = 7
            assert await market.quote("PEARL_USDT") == {**initial, "stale": True}
            assert connect.call_count == 2
            clock = 59
            assert (await market.quote("PEARL_USDT"))["stale"]
            clock = 60
            with pytest.raises(gate.MarketUnavailable):
                await market.quote("PEARL_USDT")
            clock = 65
            response.read.side_effect = None
            response.read.return_value = json.dumps([{
                **ROW, "last": "0.00000000000120", "highest_bid": "0.00", "lowest_ask": "",
            }]).encode()
            new = await market.quote("PEARL_USDT")
            assert new["last"] == "0.00000000000120"
            assert new["highest_bid"] is new["lowest_ask"] is None
            assert not new["stale"]
        finally:
            market.close()

    asyncio.run(test_quotes())


@pytest.mark.parametrize("status,body", [
    (302, [ROW]), (200, [{**ROW, "currency_pair": "ETH_USDT"}]), (200, [ROW, ROW]),
    (200, [None]), (200, [{**ROW, "last": True}]), (200, [{**ROW, "highest_bid": "NaN"}]),
    (200, [{**ROW, "lowest_ask": "-1"}]), (200, b"bad json"),
    (200, b" " * gate._BODY_LIMIT + json.dumps([ROW]).encode()),
])
def test_rejects_redirect_mismatched_or_untrusted_quotes(https, status, body):
    connect, response = https
    response.status = status
    response.read.return_value = body if isinstance(body, bytes) else json.dumps(body).encode()
    market = gate.GateMarket()
    try:
        with pytest.raises(gate.MarketUnavailable):
            asyncio.run(market.quote("PEARL_USDT"))
        connect.return_value.close.assert_called_once()
    finally:
        market.close()


def test_concurrent_clients_share_a_fetch_without_queuing_other_pairs(monkeypatch, https):
    connect, response = https
    monkeypatch.setattr(gate, "_MAX_PENDING", 1)
    entered, release = Event(), Event()

    def pending_read(_):
        entered.set()
        assert release.wait(timeout=3)
        return json.dumps([ROW]).encode()

    response.read.side_effect = pending_read

    async def exercise():
        market = gate.GateMarket()
        try:
            first = asyncio.create_task(market.quote("PEARL_USDT"))
            assert await asyncio.to_thread(entered.wait, 2)
            waiter = asyncio.create_task(market.quote("PEARL_USDT"))
            await asyncio.sleep(0)
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
            with pytest.raises(gate.MarketUnavailable):
                await market.quote("ETH_BTC")
            release.set()
            assert (await waiter)["last"] == ROW["last"]
            connect.assert_called_once()
        finally:
            release.set()
            market.close()

    asyncio.run(exercise())
