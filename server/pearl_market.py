"""Public PearlFortune calculator inputs. No miner or account identifiers."""
from __future__ import annotations

import asyncio
import json
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from http.client import HTTPException as HTTPError, HTTPSConnection
from time import monotonic, time


_SUMMARY = "/pearl/api/v1/summary?hours=24&tz_offset_min=480"
_FEES = "/pearl/api/v1/stats/pool-fee-rate"
_FX = "/pearl/api/v1/market/fx"
_PATHS = (_SUMMARY, _FEES, _FX)
_BODY_LIMIT = 512 * 1024
_TIMEOUT = 5
_CACHE_SECONDS = 60
_MAX_AGE = 300
_WINDOWS = (0, 1, 8, 24)


class PearlUnavailable(Exception):
    pass


def _number(value: object) -> float | None:
    if type(value) not in (int, float) or value < 0 or not math.isfinite(value):
        return None
    return float(value)


def _timestamp(value: object, max_age: int) -> float:
    stamp = _number(value)
    if not stamp or not -60 <= time() - stamp < max_age:
        raise PearlUnavailable
    return stamp


def _per_ph(value: object) -> float | None:
    # The upstream daily rates are per MH/s. 1 PH/s = 1e9 MH/s.
    rate = _number(value)
    return _number(rate * 1e9) if rate is not None else None


def _yields(data: dict, *, include_windows: bool = False) -> dict:
    stats = data.get("pool_stats")
    rows = stats.get("rolling_stats") if isinstance(stats, dict) else None
    if not isinstance(rows, list):
        raise PearlUnavailable
    result = {}
    windows = {}
    for hours in _WINDOWS:
        selected = [row for row in rows if isinstance(row, dict) and _number(row.get("hours")) == hours]
        row = selected[0] if len(selected) == 1 else {}
        shares = row.get("share_statistics")
        complete = isinstance(shares, dict) and shares.get("complete") is True
        zero_filled = row.get("economics_zero_filled") is True
        # Only export the public scalar fields used in the explanation. Never
        # infer either a zero block count or a complete window from yield=0.
        start, end = _number(row.get("from")), _number(row.get("to"))
        valid_window = (
            hours > 0 and start is not None and end is not None and 0 < start < end < 253402300800
            and end - start == hours * 3600
        )
        count = row.get("block_count")
        blocks = count if hours and type(count) is int and 0 <= count < 2**53 else None
        if shares is not None and not zero_filled and not complete:
            row = {}
        pps = row.get("subsidy_yield")
        if pps is None:
            pps = row.get("theoretical_yield" if hours else "yield")
        result[str(hours)] = {"pplns": _per_ph(row.get("yield")), "pps": _per_ph(pps)}
        windows[str(hours)] = {
            "from": int(start) if valid_window else None,
            "to": int(end) if valid_window else None,
            "blocks": blocks if row else None,
            "complete": complete if hours else None,
            "zero_filled": zero_filled,
            "pps_source": ("subsidy" if row.get("subsidy_yield") is not None else "theoretical")
            if result[str(hours)]["pps"] is not None else None,
        }
    if not any(v is not None for item in result.values() for v in item.values()):
        raise PearlUnavailable
    return {"yields": result, "windows": windows} if include_windows else result


def _fetch(path: str) -> tuple[dict | float, float | None]:
    # A fixed HTTPS origin, no redirects or forwarded request headers.
    conn = HTTPSConnection("pearlfortune.org", timeout=3)
    try:
        conn.request("GET", path, headers={"Accept": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise PearlUnavailable
        raw = response.read(_BODY_LIMIT + 1)
    finally:
        conn.close()
    if len(raw) > _BODY_LIMIT:
        raise PearlUnavailable
    payload = json.loads(raw)
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        raise PearlUnavailable
    if path == _FX:
        rate = _number(data.get("usd_cny_rate"))
        if not rate:
            raise PearlUnavailable
        stamp = _timestamp(data.get("usd_cny_rate_updated_at"), 86400)
        return rate, stamp + 86400
    if data.get("chain") != "pearl":
        raise PearlUnavailable
    if path == _SUMMARY:
        stamp = _timestamp(data.get("generated_at"), _MAX_AGE)
        return _yields(data, include_windows=True), stamp + _MAX_AGE
    pplns = _number(data.get("pool_fee_rate"))
    pps = _number(data.get("pps_fee_rate"))
    fees = {"pplns": pplns if pplns is not None and pplns < 1 else None,
            "pps": pps if pps is not None and pps <= 1 else None}
    if all(v is None for v in fees.values()):
        raise PearlUnavailable
    return fees, None


@dataclass(frozen=True)
class _Sample:
    value: dict | float
    fetched: float
    fetched_at: str
    expires: float | None


class PearlMarket:
    """One cache per controller. A failed FX source cannot block PRL estimates."""

    def __init__(self) -> None:
        self._samples: dict[str, _Sample] = {}
        self._retry: dict[str, float] = {}
        self._pending: dict[str, asyncio.Task] = {}
        self._pool = ThreadPoolExecutor(max_workers=len(_PATHS), thread_name_prefix="pearl-stats")

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    async def _refresh(self, path: str) -> None:
        started = monotonic()
        try:
            value, expires = await asyncio.get_running_loop().run_in_executor(self._pool, _fetch, path)
            now = monotonic()
            if now - started >= _TIMEOUT:
                raise PearlUnavailable
            self._samples[path] = _Sample(value, now, datetime.now(timezone.utc).isoformat(), expires)
            self._retry[path] = now + _CACHE_SECONDS
        except (PearlUnavailable, OSError, HTTPError, ValueError, OverflowError, RecursionError):
            self._retry[path] = monotonic() + 10
        finally:
            self._pending.pop(path, None)

    async def metrics(self, *, include_windows: bool = False) -> dict:
        now = monotonic()
        for path in _PATHS:
            if path not in self._pending and now >= self._retry.get(path, 0):
                self._pending[path] = asyncio.create_task(self._refresh(path))
        if self._pending:
            # Keep a worker's slot until it exits, even after timeout or caller cancellation.
            await asyncio.wait(tuple(self._pending.values()), timeout=_TIMEOUT)
        now, wall = monotonic(), time()
        usable = {path: item for path, item in self._samples.items()
                  if now - item.fetched < _MAX_AGE and (item.expires is None or wall < item.expires)}
        if _SUMMARY not in usable or _FEES not in usable:
            raise PearlUnavailable
        oldest = min(usable.values(), key=lambda item: item.fetched)
        summary = usable[_SUMMARY].value
        if not isinstance(summary, dict):
            raise PearlUnavailable
        return {
            "yields": summary["yields"],
            **({"windows": summary["windows"]} if include_windows else {}),
            "fees": usable[_FEES].value,
            "usd_cny": usable[_FX].value if _FX in usable else None,
            "fetched_at": oldest.fetched_at,
            "stale": now - oldest.fetched >= _CACHE_SECONDS,
        }
