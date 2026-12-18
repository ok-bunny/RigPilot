"""Manual HTTPS ingress changes and one-shot health timings for one device."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any

import requests

from .config import AgentConfig
from .fsutil import fsync_directory
from .state import AgentState, StateError, _enrollment_file_identity, _read_pending_payload


CAPABILITY = "controller_node.switch.v1"
IPV4_CAPABILITY = "controller_node.ipv4.v1"
SWITCH_CAPABILITIES = (CAPABILITY, IPV4_CAPABILITY)
LATENCY_CAPABILITY = "controller_node.latency.v1"
NODE_CAPABILITIES = (*SWITCH_CAPABILITIES, LATENCY_CAPABILITY)
LATENCY_RESULT_KEY = "controller_node_latency_result"
ENROLLMENT_PROTOCOL = "rigpilot.enrollment.v2"
RESULT_KEY = "controller_node_result"
_ID = re.compile(r"[0-9a-f]{32}")
_PROOF = re.compile(r"[0-9a-f]{64}")
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
# Keep the same special-use exclusions as the controller and browser. The
# classifications reported by ipaddress.is_global vary by Python release.
_EXCLUDED_IPV4 = tuple(ipaddress.IPv4Network(cidr) for cidr in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
    "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
    "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
    "203.0.113.0/24", "224.0.0.0/3",
))
_REASONS = ("probe", "heartbeat", "invalid", "persist")
_HISTORY_LIMIT = 128
_PROBE_SECONDS = 4.0
_LIFETIME_SECONDS = 120.0
_LATENCY_LIFETIME = 90.0
_MAX_NODES = 10
LOGGER = logging.getLogger(__name__)


def node_origin(value: object) -> str | None:
    """Validate an HTTPS DNS or canonical public IPv4 origin before any I/O."""
    if not isinstance(value, str) or not value.isascii() or len(value) > 262:
        return None
    origin = value.lower().removesuffix("/")
    if not origin.startswith("https://"):
        return None
    host = origin[8:]
    parts = host.split(".")
    if (len(host) > 253 or len(parts) < 2 or host.endswith((".localhost", ".local"))
            or not all(_LABEL.fullmatch(part) for part in parts)):
        return None
    # A numeric final label can invoke legacy address parsing. Never send
    # malformed addresses, shorthand or non-decimal forms to a DNS resolver.
    if re.fullmatch(r"[0-9]+|0x[0-9a-f]*", parts[-1]):
        try:
            address = ipaddress.IPv4Address(host)
        except ValueError:
            return None
        if str(address) != host or any(address in block for block in _EXCLUDED_IPV4):
            return None
    return origin


def _valid_id(value: object) -> bool:
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")


def _private_file(info: os.stat_result) -> tuple[Any, ...]:
    if info.st_nlink != 1:
        raise StateError("controller node record must not be linked")
    return _enrollment_file_identity(info)


def _publish(path: Path, data: bytes) -> None:
    try:
        _private_file(path.lstat())
    except FileNotFoundError:
        pass
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            if os.name != "nt":
                os.fchmod(f.fileno(), 0o600)
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        if os.name != "nt":
            fsync_directory(path.parent, strict=True)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def _anonymous_json(
    endpoint: str, verify: bool | str, proxies: dict[str, str], timeout: float,
) -> Any:
    def block_redirect(response: requests.Response, **_kwargs: Any) -> None:
        # Requests can buffer a redirect body to prepare Response.next even
        # with redirects disabled. Reject it before that unbounded read.
        if response.is_redirect:
            response.close()
            raise requests.HTTPError("Unexpected node redirect")

    # Deliberately use a new, anonymous session. No credentials, cookies,
    # client cert, .netrc, original session headers, or proof go on this GET.
    with requests.Session() as session:
        session.trust_env = False
        session.proxies.update(proxies)
        session.hooks["response"].append(block_redirect)
        with session.get(
            endpoint,
            timeout=timeout, allow_redirects=False, verify=verify, stream=True,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
        ) as response:
            if response.status_code != 200 or response.history:
                raise requests.HTTPError("Unexpected node response")
            if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                raise ValueError("Unexpected node encoding")
            raw = bytearray()
            for chunk in response.iter_content(chunk_size=1024):
                if len(raw) + len(chunk) > 1024:
                    raise ValueError("Node response exceeded size limit")
                raw.extend(chunk)
            return json.loads(raw)


def _probe(
    url: str, request_id: str, proof: str, verify: bool | str,
    proxies: dict[str, str], timeout: float,
) -> bool:
    document = _anonymous_json(
        url + "/api/agent/controller-node/probe/" + request_id, verify, proxies, timeout,
    )
    return (
        isinstance(document, dict) and set(document) == {"id", "proof"}
        and document["id"] == request_id and isinstance(document["proof"], str)
        and hmac.compare_digest(proof, document["proof"])
    )


class _LatencyBatch:
    """Keep the result on this identity until ACK without blocking heartbeats."""

    def __init__(
        self, request_id: str, urls: list[str], timeout: float, *, budget: float = _PROBE_SECONDS,
    ):
        self.request_id = request_id
        self.urls = tuple(urls)
        self.started = time.monotonic()
        self.deadline = self.started + min(budget, timeout)
        self.complete = threading.Event()
        self._rows: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()
        self.sent = False

    def launch(
        self, verify: bool | str, proxies: dict[str, str], slots: threading.BoundedSemaphore,
    ) -> None:
        # A stuck DNS resolver must not accumulate new threads on every click.
        for url in self.urls:
            if not slots.acquire(blocking=False):
                self._record(url, None, "timeout")
                continue
            try:
                threading.Thread(
                    target=self._measure, args=(url, verify, dict(proxies), slots),
                    name="controller-node-latency", daemon=True,
                ).start()
            except RuntimeError:
                slots.release()
                self._record(url, None, "connect")

    def _measure(
        self, url: str, verify: bool | str, proxies: dict[str, str], slots: threading.BoundedSemaphore,
    ) -> None:
        ms, error = None, None
        try:
            start = time.monotonic()
            if start >= self.deadline:
                return
            doc = _anonymous_json(url + "/api/health", verify, proxies, self.deadline - start)
            elapsed = time.monotonic() - start
            if (not isinstance(doc, dict) or doc.get("status") != "ok"
                    or doc.get("enrollment_protocol") != ENROLLMENT_PROTOCOL):
                error = "invalid"
            else:
                ms = max(0, round(elapsed * 1000))
        except requests.exceptions.Timeout:
            error = "timeout"
        except requests.exceptions.SSLError:
            error = "tls"
        except requests.HTTPError:
            error = "http"
        except (ValueError, RecursionError):
            error = "invalid"
        except Exception:
            # Network exceptions can contain local paths, proxy credentials or
            # response content. Never return their text in the result.
            error = "connect"
        finally:
            slots.release()
        self._record(url, ms, error)

    def _record(self, url: str, ms: int | None, error: str | None) -> None:
        with self._lock:
            if time.monotonic() < self.deadline:
                self._rows[url] = {"url": url, "ms": ms, "error": error}
                if len(self._rows) == len(self.urls):
                    self.complete.set()

    def result(self) -> dict[str, Any] | None:
        with self._lock:
            if len(self._rows) < len(self.urls):
                if time.monotonic() < self.deadline:
                    return None
                for url in self.urls:
                    self._rows.setdefault(url, {"url": url, "ms": None, "error": "timeout"})
            self.sent = True
            return {"id": self.request_id, "results": [dict(self._rows[url]) for url in self.urls]}


def select_bootstrap_node() -> str:
    """One bounded, anonymous race for a fresh installation, before enrollment."""
    from .bootstrap_origins import TRUSTED_ORIGINS

    if (not 1 <= len(TRUSTED_ORIGINS) <= _MAX_NODES
            or any(not url or node_origin(url) != url for url in TRUSTED_ORIGINS)
            or len(set(TRUSTED_ORIGINS)) != len(TRUSTED_ORIGINS)):
        raise RuntimeError("Invalid packaged controller list")
    # Daemon workers plus a shared deadline keep even a blocked resolver
    # from holding up first contact. No Agent configuration or state is loaded.
    batch = _LatencyBatch("bootstrap", list(TRUSTED_ORIGINS), 6.0, budget=6.0)
    batch.launch(True, {}, threading.BoundedSemaphore(_MAX_NODES))
    while (report := batch.result()) is None:
        batch.complete.wait(max(0.0, batch.deadline - time.monotonic()))
    healthy = [row for row in report["results"] if row["ms"] is not None and row["error"] is None]
    if not healthy:
        raise RuntimeError("No verified controller available. Check the network and system clock, then retry.")
    # Results are in the trusted list's order. Equal integer timings are stable.
    return min(healthy, key=lambda row: row["ms"])["url"]


class _Trial:
    """Probe between heartbeats. A late worker can never change the route."""

    def __init__(self, request_id: str, url: str):
        self.request_id = request_id
        self.url = url
        self.started = time.monotonic()
        self.done = threading.Event()
        self.valid = False

    def check(self, proof: str, verify: bool | str, proxies: dict[str, str], timeout: float) -> None:
        try:
            self.valid = _probe(
                self.url, self.request_id, proof, verify, proxies, timeout,
            ) and time.monotonic() - self.started <= _PROBE_SECONDS
        except Exception:
            # No exception text here: HTTP and proxy errors may contain URLs.
            self.valid = False
        finally:
            self.done.set()


class ControllerNodes:
    """Only the heartbeat thread owns transitions and writes the private record."""

    def __init__(self, config: AgentConfig):
        self.base = node_origin(config.server_url)
        self.active = config.server_url
        self._fallback: str | None = None
        self.path = config.state_file.with_name("." + config.state_file.name + ".controller-node")
        self._identity: bytes | None = None
        self._recent: list[str] = []
        self._failure: dict[str, str] | None = None
        self._trial: _Trial | None = None
        self._worker: threading.Thread | None = None
        self._latency: _LatencyBatch | None = None
        self._latency_recent: list[str] = []
        self._latency_slots = threading.BoundedSemaphore(_MAX_NODES)

    def bind(self, state: AgentState) -> None:
        if not self.base:
            return
        # A different bootstrap origin, device, or rotated secret invalidates
        # an old override. Neither device credential is stored in the record.
        key = hmac.digest(
            state.agent_secret.encode(), _canonical([CAPABILITY, self.base, state.agent_id]), "sha256",
        )
        if self._identity == key:
            return
        self._identity = key
        self._fallback = None
        self.active, self._trial, self._failure, self._recent = self.base, None, None, []
        self._latency, self._latency_recent = None, []
        try:
            raw = _read_pending_payload(self.path, "controller node", _private_file)
            if raw is None:
                return
            doc = json.loads(raw)
            if not isinstance(doc, dict) or set(doc) != {"url", "recent", "failure", "mac"}:
                return
            mac = doc.pop("mac")
            if not isinstance(mac, str) or not hmac.compare_digest(mac, self._sign(doc)):
                return
            active, recent, failure = doc["url"], doc["recent"], doc["failure"]
            if (not active or node_origin(active) != active
                    or not isinstance(recent, list) or len(recent) > _HISTORY_LIMIT
                    or not all(_valid_id(value) for value in recent)):
                return
            if failure is not None and (
                not isinstance(failure, dict) or set(failure) != {"id", "status", "reason"}
                or failure["id"] not in recent or failure["status"] != "failed"
                or failure["reason"] not in _REASONS
            ):
                return
            self.active, self._recent, self._failure = active, recent, failure
        except (OSError, StateError, ValueError, TypeError, RecursionError):
            LOGGER.warning("controller node record ignored", extra={"event": "node_record_invalid"})

    def _sign(self, doc: dict[str, Any]) -> str:
        assert self._identity is not None
        return hmac.new(self._identity, _canonical(doc), hashlib.sha256).hexdigest()

    def _store(self, active: str, failure: dict[str, str] | None) -> bool:
        doc: dict[str, Any] = {"url": active, "recent": self._recent, "failure": failure}
        try:
            _publish(self.path, _canonical({**doc, "mac": self._sign(doc)}))
            return True
        except (OSError, StateError, ValueError):
            LOGGER.warning("controller node save failed", extra={"event": "node_record_write_failed"})
            return False

    def _fail(self, request_id: str, reason: str) -> None:
        self._trial = None
        self._failure = {"id": request_id, "status": "failed", "reason": reason}
        self._store(self.active, self._failure)

    def prepare(self) -> tuple[str, dict[str, str] | None]:
        trial = self._trial
        if trial is not None:
            remaining = max(0.0, _PROBE_SECONDS - (time.monotonic() - trial.started))
            if (not trial.done.wait(remaining) or not trial.valid
                    or time.monotonic() - trial.started >= _LIFETIME_SECONDS):
                self._fail(trial.request_id, "probe")
            else:
                # A crash between sending credentials and committing the ACK
                # must restart at the old node and correct any lost reply.
                marker = {"id": trial.request_id, "status": "failed", "reason": "heartbeat"}
                if self._store(self.active, marker):
                    return trial.url, {"id": trial.request_id, "status": "succeeded"}
                self._fail(trial.request_id, "persist")
        if self._fallback is not None:
            # A manual failure receipt is bound to its original node.
            return self._fallback, None
        return self.active, self._failure

    def unavailable(self, origin: str, *, verify: bool | str) -> None:
        """Schedule just the next normal heartbeat, never replay a POST or a command."""
        from .bootstrap_origins import TRUSTED_ORIGINS

        manual_trial = self._trial is not None
        self.abort_trial()
        # A failed administrator-initiated move rolls back to its last good
        # origin first. Independent installations never join this node set.
        if (manual_trial or not verify or not self._identity or len(TRUSTED_ORIGINS) < 2
                or self.base not in TRUSTED_ORIGINS or self.active not in TRUSTED_ORIGINS
                or origin not in TRUSTED_ORIGINS):
            return
        candidate = TRUSTED_ORIGINS[(TRUSTED_ORIGINS.index(origin) + 1) % len(TRUSTED_ORIGINS)]
        if candidate != self.active and candidate and node_origin(candidate) == candidate:
            self._fallback = candidate

    def abort_trial(self) -> None:
        self._fallback = None
        if self._trial is not None:
            self._fail(self._trial.request_id, "heartbeat")

    def latency_result(self) -> dict[str, Any] | None:
        if self._latency and time.monotonic() - self._latency.started >= _LATENCY_LIFETIME:
            self._latency = None
        return self._latency.result() if self._latency else None

    def _receive_latency(
        self, data: dict[str, Any], verify: bool | str, proxies: dict[str, str], timeout: float,
    ) -> None:
        pending = self._latency
        if (pending and pending.sent
                and data.get("node_latency_ack") == {"id": pending.request_id}):
            self._latency = None
        offer = data.get("node_latency")
        if (not self.base or not verify or self._trial or "node_switch" in data
                or data["commands"] or not isinstance(offer, dict) or set(offer) != {"id", "urls"}):
            return
        request_id, urls = offer["id"], offer["urls"]
        if (not _valid_id(request_id) or request_id in self._latency_recent
                or not isinstance(urls, list) or not 2 <= len(urls) <= _MAX_NODES
                or not all(isinstance(url, str) and node_origin(url) == url for url in urls)
                or len(set(urls)) != len(urls) or self.active not in urls):
            return
        if self._latency and not self._latency.sent:
            return
        self._latency_recent = (self._latency_recent + [request_id])[-_HISTORY_LIMIT:]
        self._latency = _LatencyBatch(request_id, urls, timeout)
        self._latency.launch(verify, proxies, self._latency_slots)

    def received(
        self, data: dict[str, Any], *, verify: bool | str, proxies: dict[str, str], timeout: float,
    ) -> None:
        """Process only an accepted, non-stale heartbeat with a command array."""
        if self._fallback is not None:
            # Only an accepted, fresh authenticated heartbeat commits a route.
            # On a disk error keep serving on the confirmed route in memory;
            # after a restart the last durable route is tried again.
            self.active, self._fallback = self._fallback, None
            persisted = self._store(self.active, self._failure)
            LOGGER.info("controller failover confirmed", extra={
                "event": "controller_failover_confirmed", "persisted": persisted,
            })
        self._receive_latency(data, verify, proxies, timeout)
        ack = data.get("node_switch_ack")
        if self._trial is not None:
            trial = self._trial
            if (ack != {"id": trial.request_id, "status": "succeeded"}
                    or time.monotonic() - trial.started >= _LIFETIME_SECONDS):
                self.abort_trial()
            elif not self._store(trial.url, None):
                self._fail(trial.request_id, "persist")
            else:
                self.active, self._trial, self._failure = trial.url, None, None
            return
        if self._failure and ack == {"id": self._failure["id"], "status": "failed"}:
            self._failure = None
            self._store(self.active, None)
        offer = data.get("node_switch")
        if not self.base or not isinstance(offer, dict):
            return
        request_id = offer.get("id")
        if not _valid_id(request_id) or request_id in self._recent:
            return
        self._recent = (self._recent + [request_id])[-_HISTORY_LIMIT:]
        target, proof = node_origin(offer.get("url")), offer.get("proof")
        if (set(offer) != {"id", "from_url", "url", "proof"}
                or node_origin(offer.get("from_url")) != self.active
                or not target or target == self.active
                or not isinstance(proof, str) or not _PROOF.fullmatch(proof)
                or data["commands"] or not verify):
            self._fail(request_id, "invalid")
            return
        if self._worker is not None and self._worker.is_alive():
            self._fail(request_id, "probe")
            return
        self._failure = None
        # The probe itself consumes a delivery at the controller. If the
        # process exits here, the next start must explicitly report failure.
        marker = {"id": request_id, "status": "failed", "reason": "probe"}
        if not self._store(self.active, marker):
            self._fail(request_id, "persist")
            return
        self._trial = _Trial(request_id, target)
        try:
            self._worker = threading.Thread(
                target=self._trial.check, name="controller-node-probe", daemon=True,
                args=(proof, verify, dict(proxies), min(_PROBE_SECONDS, timeout)),
            )
            self._worker.start()
        except RuntimeError:
            self._fail(request_id, "probe")
