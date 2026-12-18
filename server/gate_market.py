"""Read-only Gate spot quotes, shared within one controller lifespan."""
from __future__ import annotations

import asyncio
import json
import re
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from http.client import HTTPException as HTTPError, HTTPSConnection
from time import monotonic
from urllib.parse import urlencode


PAIR_PATTERN = r"^[A-Za-z0-9]{1,24}_[A-Za-z0-9]{1,24}$"
_BODY_LIMIT = 64 * 1024
_TIMEOUT = 4.0
_CACHE_SECONDS = 4
_MAX_AGE = 60
_MAX_PAIRS = 64
_MAX_PENDING = 4


class UnknownPair(Exception):
    pass


class MarketUnavailable(Exception):
    pass


def _price(value: object) -> str | None:
    # A missing side of the book is not a bid or ask at zero. Retain all
    # exchange-provided digits, including trailing zeros, for valid prices.
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) > 64 or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value):
        raise ValueError("Invalid spot price")
    return value if value.strip("0.") else None


def _fetch(pair: str) -> dict[str, str | None]:
    # HTTPSConnection uses verified TLS and does not follow redirects or
    # forward the user's session headers to the exchange.
    conn = HTTPSConnection("api.gateio.ws", timeout=3)
    try:
        query = urlencode({"currency_pair": pair})
        conn.request("GET", "/api/v4/spot/tickers?" + query, headers={"Accept": "application/json"})
        response = conn.getresponse()
        if response.status not in (200, 400, 404):
            raise MarketUnavailable
        body = response.read(_BODY_LIMIT + 1)
    finally:
        conn.close()
    if len(body) > _BODY_LIMIT:
        raise MarketUnavailable
    payload = json.loads(body)
    if response.status != 200:
        if isinstance(payload, dict) and payload.get("label") in ("INVALID_CURRENCY", "INVALID_CURRENCY_PAIR"):
            raise UnknownPair
        raise MarketUnavailable
    if payload == []:
        raise UnknownPair
    if not isinstance(payload, list) or len(payload) != 1:
        raise MarketUnavailable
    row = payload[0]
    if not isinstance(row, dict) or row.get("currency_pair") != pair:
        raise MarketUnavailable
    last = _price(row.get("last"))
    if last is None:
        raise MarketUnavailable
    return {
        "currency_pair": pair,
        "last": last,
        "highest_bid": _price(row.get("highest_bid")),
        "lowest_ask": _price(row.get("lowest_ask")),
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


@dataclass(frozen=True)
class _Entry:
    data: dict[str, str | None] | None
    fetched: float
    retry_at: float
    unknown: bool = False


class GateMarket:
    def __init__(self) -> None:
        self._cache: OrderedDict[str, _Entry] = OrderedDict()
        self._pending: dict[str, asyncio.Task[_Entry]] = {}
        self._pool = ThreadPoolExecutor(max_workers=_MAX_PENDING, thread_name_prefix="gate-spot")

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    async def _refresh(self, pair: str, cached: _Entry | None) -> _Entry:
        started = monotonic()
        try:
            data = await asyncio.get_running_loop().run_in_executor(self._pool, _fetch, pair)
            now = monotonic()
            if now - started >= _TIMEOUT:
                raise MarketUnavailable
            entry = _Entry(data, now, now + _CACHE_SECONDS)
        except UnknownPair:
            entry = _Entry(None, 0, monotonic() + 30, unknown=True)
        except (MarketUnavailable, OSError, HTTPError, ValueError, RecursionError):
            # Back off, but never renew the age of an earlier good snapshot.
            entry = _Entry(cached.data if cached else None, cached.fetched if cached else 0, monotonic() + 5)
        finally:
            self._pending.pop(pair, None)
        self._cache[pair] = entry
        self._cache.move_to_end(pair)
        if len(self._cache) > _MAX_PAIRS:
            self._cache.popitem(last=False)
        return entry

    async def quote(self, pair: str) -> dict[str, str | bool | None]:
        pair = pair.upper()
        entry = self._cache.get(pair)
        if entry is None or monotonic() >= entry.retry_at:
            task = self._pending.get(pair)
            if task is None and len(self._pending) < _MAX_PENDING:
                task = asyncio.create_task(self._refresh(pair, entry))
                self._pending[pair] = task
            if task is not None:
                # A slow DNS lookup cannot tie up a dashboard request forever.
                # Retain the slot until the worker exits, even if all callers leave.
                try:
                    entry = await asyncio.wait_for(asyncio.shield(task), timeout=_TIMEOUT)
                except asyncio.TimeoutError:
                    pass
        now = monotonic()
        if entry and entry.unknown and now < entry.retry_at:
            raise UnknownPair
        if not entry or not entry.data or now - entry.fetched >= _MAX_AGE:
            raise MarketUnavailable
        return {**entry.data, "stale": now - entry.fetched >= _CACHE_SECONDS}
