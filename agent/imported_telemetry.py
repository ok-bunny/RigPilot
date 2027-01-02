"""Local telemetry for a single, independently verified native process.

The import contract authorizes a parser and a path, never a host. Only the
launch record supplies the port. Both that record and the process incarnation
are verified by inventory before and after this bounded sampling operation.
"""
from __future__ import annotations

from collections import OrderedDict
from datetime import datetime, timezone
import http.client
import io
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import threading
import time
from typing import Any, Callable

import psutil

from server.miner_adapters.telemetry import SAMPLE_LIMITS, decode_hive, normalize, pf_log_boundary
from .fsutil import is_link_or_reparse, normalized_path
from .imported_runtime import checked_flight, dual_flight_digest, preset, _verified_image
from .linux_gpu_telemetry import canonical_pci_id
from .process_identity import managed_argv_fingerprint

_HOST = "127.0.0.1"
_HTTP_BUDGET = 2.0
_MAX_FRAMING = 16 * 1024
_NS = 1_000_000_000


def _valid_port(port: Any) -> bool:
    return type(port) is int and 1024 <= port <= 65535


def _listening_addresses(process, port: int) -> list[str]:
    return [s.laddr.ip for s in process.net_connections(kind="tcp")
            if s.status == psutil.CONN_LISTEN and s.laddr and s.laddr.port == port]


def _listener(process, port: int) -> bool:
    if not _valid_port(port) or not process.is_running():
        return False
    # Generic adapters never accept a wildcard, even alongside loopback.
    owners = _listening_addresses(process, port)
    return _HOST in owners and all(ip in {_HOST, "::1"} for ip in owners)


def listener_owned(pid: int, port: int) -> bool:
    """Verify a private IPv4 listener on the selected PID, without contacting it."""
    if type(pid) is not int or pid <= 0 or not _valid_port(port):
        return False
    try:
        return _listener(psutil.Process(pid), port)
    except (psutil.Error, OSError, ValueError, AttributeError, NotImplementedError):
        return False


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("local telemetry timed out")
    return remaining


class _ResponseStream(io.RawIOBase):
    """Cap total time and bytes on the wire, including headers and chunk framing."""

    def __init__(self, sock, deadline, limit):
        self.sock = sock
        self.deadline = deadline
        self.remaining = limit + _MAX_FRAMING

    def readable(self):
        return True

    def makefile(self, mode):
        return io.BufferedReader(self)

    def readinto(self, buffer):
        self.sock.settimeout(_remaining(self.deadline))
        count = self.sock.recv_into(buffer, min(len(buffer), self.remaining + 1))
        self.remaining -= count
        if self.remaining < 0:
            raise ValueError("oversized local telemetry response")
        return count


def _verify_peer(process, sock, port, deadline, *, direct_owner=None):
    # A matching listener alone cannot exclude port reuse or SO_REUSEPORT.
    # Wait for the exact accepted connection on this process before sending.
    local = sock.getsockname()
    if local[0] != _HOST or sock.getpeername() != (_HOST, port):
        raise ValueError("unexpected local telemetry endpoint")
    while True:
        if not process.is_running():
            raise ValueError("process stopped during telemetry")
        def matches(s):
            return (s.status == psutil.CONN_ESTABLISHED and tuple(s.laddr) == (_HOST, port)
                    and tuple(s.raddr) == local)
        count = sum(matches(s) for s in process.net_connections(kind="tcp4"))
        if count > 1:
            raise ValueError("ambiguous local telemetry endpoint")
        if count == 1:
            if direct_owner is not None:
                owners = [s.pid for s in psutil.net_connections(kind="tcp4") if matches(s)]
                if process.pid != direct_owner or owners != [direct_owner]:
                    raise ValueError("unverified direct telemetry peer")
            return
        time.sleep(min(0.02, _remaining(deadline)))


def _http_sample(process, port: int, path: str, limit: int) -> bytes:
    return _read_local_http(process, port, path, limit, lambda: _listener(process, port))


def _onezero_owner(parent, record):
    from .onezero_process import Invocation

    invocation = Invocation(parent, record)
    port = record["api_port"]
    owner = invocation.worker or parent

    def owns():
        invocation.verify()
        return (_listener(owner, port)
                and (owner is parent or not _listening_addresses(parent, port)))

    if not owns():
        raise ValueError("no private OneZeroMiner listener")
    return owner, owns


def onezero_ready(parent, record):
    try:
        _onezero_owner(parent, record)
        return True
    except (psutil.Error, OSError, ValueError, TypeError, KeyError, AttributeError):
        return False


def _read_local_http(process, port: int, path: str, limit: int, owns: Callable[[], bool],
                     *, direct_owner=None) -> bytes:
    if (not _valid_port(port) or not isinstance(path, str)
            or not re.fullmatch(r"/[a-zA-Z0-9._/-]{0,127}", path)
            or "//" in path or set(path.split("/")).intersection({".", ".."})):
        raise ValueError("invalid local telemetry endpoint")
    deadline = time.monotonic() + _HTTP_BUDGET
    if not owns():
        raise ValueError("no verified local telemetry listener")
    # Raw IPv4 loopback bypasses DNS, proxy discovery, netrc and redirects.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(min(0.25, _remaining(deadline)))
        sock.connect((_HOST, port))
        _verify_peer(process, sock, port, min(deadline, time.monotonic() + 0.5),
                     direct_owner=direct_owner)
        if not owns():
            raise ValueError("local telemetry owner changed during connect")
        sock.settimeout(_remaining(deadline))
        sock.sendall((
            f"GET {path} HTTP/1.1\r\nHost: {_HOST}:{port}\r\n"
            "Accept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
        ).encode("ascii"))
        with http.client.HTTPResponse(_ResponseStream(sock, deadline, limit)) as response:
            response.begin()
            headers = response.headers
            if (response.status != 200 or headers.defects
                    or headers.get("Content-Encoding", "identity").lower() != "identity"
                    or headers.get("Transfer-Encoding", "chunked").lower() != "chunked"
                    or any(len(headers.get_all(k, [])) > 1 for k in (
                        "Content-Length", "Transfer-Encoding", "Content-Encoding"))):
                raise ValueError("invalid local telemetry response")
            size = headers.get("Content-Length")
            if size is not None and (
                "Transfer-Encoding" in headers or not re.fullmatch("[0-9]{1,8}", size)
                or int(size) > limit
            ):
                raise ValueError("invalid local telemetry length")
            payload = response.read(limit + 1)
            if not 0 < len(payload) <= limit or (size is not None and len(payload) != int(size)):
                raise ValueError("incomplete local telemetry response")
    if not owns():
        raise ValueError("listener disappeared during telemetry")
    _remaining(deadline)
    return payload


def uses_srb_listener(spec: dict) -> bool:
    """Only a validated native SRB script can request this exact loopback endpoint."""
    executable = {"linux": ("linux", "SRBMiner-MULTI"), "win32": ("windows", "SRBMiner-MULTI.exe")}
    return (sys.platform in executable and spec.get("version") == 2 and preset(spec) == "srbminer"
            and (spec["platform"], spec["executable"]) == executable[sys.platform]
            and spec["telemetry"]["kind"] == "http_json" and spec["telemetry"]["path"] == "/")


def _direct_srb_owner(process, port, image, created, digest, pid):
    """Require sole ownership by the exact native SRB process and its live image."""
    windows = sys.platform == "win32"
    expected = "SRBMiner-MULTI.exe" if windows else "SRBMiner-MULTI"
    if (type(pid) is not int or pid <= 0 or process.pid != pid or not isinstance(digest, str)
            or not re.fullmatch("[a-f0-9]{64}", digest) or image.name != expected
            or image.resolve(strict=True) != image):
        raise ValueError("invalid direct SRB identity")
    original = image.lstat()
    if not stat.S_ISREG(original.st_mode) or is_link_or_reparse(original) or original.st_nlink != 1:
        raise ValueError("invalid direct SRB image")

    def owns():
        if (process.pid != pid or not process.is_running() or process.create_time() != created
                or Path(process.exe()) != image or not os.path.samestat(image.lstat(), original)
                or _listening_addresses(process, port) != ["0.0.0.0"]):
            return False
        if not windows:
            if (not os.path.samestat(original, os.stat(f"/proc/{pid}/exe"))
                    or any(_listening_addresses(child, port) for child in process.children(recursive=False))):
                return False
        argv = process.cmdline()
        if (managed_argv_fingerprint(argv, executable=image) != digest
                or argv.count("--api-enable") != 1 or argv.count("--api-port") != 1
                or argv[argv.index("--api-port"):][:2] != ["--api-port", str(port)]):
            return False
        owners = [(s.pid, s.laddr.ip) for s in psutil.net_connections(kind="tcp4")
                  if s.status == psutil.CONN_LISTEN and s.laddr and s.laddr.port == port]
        return owners == [(pid, "0.0.0.0")]

    if not owns():
        raise ValueError("unverified direct SRB listener")
    return process, owns, pid


def _srb_listener_owner(parent, port: int, executable, create_time, argv_sha256, recorded_pid):
    """Resolve a telemetry peer only. Never rebind the managed PID or grant stop authority."""
    image = Path(executable)
    if (not _valid_port(port) or not image.is_absolute() or not parent.is_running()
            or type(create_time) not in (float, int) or parent.create_time() != create_time
            or normalized_path(parent.exe()) != normalized_path(image)):
        raise ValueError("invalid SRB telemetry identity")
    if _listener(parent, port):
        return parent, lambda: _listener(parent, port), None
    # Native SRB builds can expose statistics from either the managed main
    # process or its Linux worker. Never fall through to a child if the main
    # process binds the port but fails any part of the direct identity check.
    if sys.platform == "win32" or (sys.platform == "linux" and _listening_addresses(parent, port)):
        return _direct_srb_owner(parent, port, image, create_time, argv_sha256, recorded_pid)
    if (sys.platform != "linux" or image.name != "SRBMiner-MULTI"
            or _listening_addresses(parent, port) or image.resolve(strict=True) != image):
        raise ValueError("invalid SRB telemetry listener")
    original = image.lstat()
    if not stat.S_ISREG(original.st_mode) or is_link_or_reparse(original):
        raise ValueError("invalid SRB image")
    children = parent.children(recursive=False)
    if not 1 <= len(children) <= 32:
        raise ValueError("no unique SRB telemetry child")
    peers = [p for p in children if _listening_addresses(p, port)]
    if len(peers) != 1:
        raise ValueError("no unique SRB telemetry child")
    child, = peers
    child_started = child.create_time()

    def group(p):
        return os.getpgid(p.pid), os.getsid(p.pid), p.uids()

    expected_group = group(parent)
    expected_argv = (managed_argv_fingerprint(parent.cmdline(), executable=image)
                     if argv_sha256 is None else argv_sha256)

    def owns():
        # Recheck immediately before the GET and after the response. An
        # identical basename, PID or even an inherited socket is insufficient.
        if (parent.pid == child.pid or not parent.is_running() or not child.is_running()
                or parent.create_time() != create_time or child.create_time() != child_started
                or child_started < create_time or child.ppid() != parent.pid
                or group(parent) != expected_group or group(child) != expected_group
                or not os.path.samestat(image.lstat(), original)):
            return False
        for proc in (parent, child):
            if (Path(proc.exe()) != image
                    or not os.path.samestat(original, os.stat(f"/proc/{proc.pid}/exe"))):
                return False
        argv = parent.cmdline()
        if (argv != child.cmdline() or managed_argv_fingerprint(argv, executable=image) != expected_argv
                or argv.count("--api-port") != 1 or argv.count("--api-enable") != 1
                or argv[argv.index("--api-port"):][:2] != ["--api-port", str(port)]):
            return False
        return (_listening_addresses(child, port) in ([_HOST], ["0.0.0.0"])
                and not _listening_addresses(parent, port))
    if not owns():
        raise ValueError("unverified SRB telemetry child")
    return child, owns, None


def sample_srb(parent, port: int, *, executable, create_time, argv_sha256=None, recorded_pid=None) -> bytes:
    """Read the fixed SRBMiner API via loopback after independent launch verification."""
    owner, owns, direct_pid = _srb_listener_owner(parent, port, executable, create_time, argv_sha256, recorded_pid)
    return _read_local_http(owner, port, "/", SAMPLE_LIMITS["http_json"], owns, direct_owner=direct_pid)


def srb_listener_owned(parent, record: dict) -> bool:
    try:
        if parent.pid != record["pid"]:
            return False
        _srb_listener_owner(parent, record["api_port"], record["executable"],
                       record["create_time"], record["argv_sha256"], record["pid"])
        return True
    except (psutil.Error, OSError, ValueError, RuntimeError, KeyError, TypeError, AttributeError):
        return False


class _LogWindow:
    """Bind each progress frame to its first observation, independent of later log chatter."""

    def __init__(self, *, delayed_timestamps: bool = os.name == "nt"):
        self.frames = OrderedDict()
        self.lock = threading.Lock()
        self.delayed_timestamps = delayed_timestamps

    def sample(self, runtime: Path, record: dict, now: float, max_age: int, *,
               algorithm: str = "pearlhash", now_ns: int | None = None):
        limit = SAMPLE_LIMITS["pearl_log"]
        path = runtime / "imported.log"
        if not runtime.is_absolute() or is_link_or_reparse(runtime.lstat()):
            raise ValueError("invalid imported runtime")
        initial = path.lstat()
        if (not stat.S_ISREG(initial.st_mode) or is_link_or_reparse(initial)
                or initial.st_nlink != 1):
            raise ValueError("invalid imported log")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
        flags |= getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(path, flags), "rb") as stream:
            info = os.fstat(stream.fileno())
            # NTFS st_mtime and time.time() can round the same tick to
            # adjacent floats. The live reader compares and ages integer
            # timestamps throughout, without a tolerance for future data.
            stamp_now = now if now_ns is None else now_ns
            modified = info.st_mtime if now_ns is None else info.st_mtime_ns
            started = record["create_time"]
            if now_ns is not None:
                whole = int(started)
                started = whole * _NS + round((started - whole) * _NS)
                max_age *= _NS
            if (not os.path.samestat(info, initial) or info.st_nlink != 1
                    or modified > stamp_now or started > stamp_now):
                raise ValueError("changed or stale imported log")
            start = max(0, info.st_size - limit)
            stream.seek(start)
            data = stream.read(info.st_size - start)
            if len(data) != info.st_size - start or not os.path.samestat(info, path.lstat()):
                raise ValueError("imported log changed during read")
        if start:
            data = data.partition(b"\n")[2]
        # Never parse a partially written line. An old progress frame at the top
        # of an otherwise fresh log is not a new workload sample.
        end = data.rfind(b"\n") + 1
        last_complete = info.st_size - (len(data) - end)
        data = data[:end]
        rows = data.splitlines(keepends=True)[-4096:]
        for pos in range(len(rows) - 1, -1, -1):
            kind = pf_log_boundary(rows[pos].decode("utf-8", errors="replace"), algorithm)
            if kind == "session":
                raise ValueError("waiting for current PF session data")
            if kind in ("table", "progress"):
                break
        else:
            raise ValueError("no recent progress record")
        frame = b"".join(rows[pos:])
        offset = last_complete - len(frame)
        key = (record["pid"], record["create_time"], record["argv_sha256"],
               info.st_dev, info.st_ino, now_ns is not None)
        with self.lock:
            previous = self.frames.get(key)
            if previous and (offset < previous[0] or last_complete < previous[3]):
                raise ValueError("log session truncated")
            if previous and offset == previous[0]:
                stamp = previous[1]
            elif (self.delayed_timestamps and previous and offset >= previous[3]
                    and 0 <= stamp_now - previous[2] <= max_age and info.st_mtime_ns == previous[4]):
                # Windows can defer last-write timestamps until the inherited
                # stdout handle closes. Trust a *new complete progress record*
                # beyond the preceding read, never mere changes in file size.
                stamp = stamp_now
            elif ((previous is None and stamp_now - started > max_age)
                  or modified < started or stamp_now - modified > max_age):
                # On Agent restart there is no trustworthy age for a pre-existing
                # frame. Wait for the next progress record of this process.
                stamp = None
            else:
                stamp = modified
            self.frames[key] = (offset, stamp, stamp_now, last_complete, info.st_mtime_ns)
            self.frames.move_to_end(key)
            if len(self.frames) > 64:
                self.frames.popitem(last=False)
        if stamp is None or not 0 <= stamp_now - stamp <= max_age:
            raise ValueError("waiting for current progress")
        return frame, stamp if now_ns is None else stamp / _NS


_LOG_WINDOW = _LogWindow()


def bound_spec(sheet: dict, record: dict, system: str, packages_root: Path,
               *, runtime: Path | None = None) -> dict:
    """Verify the executable and every role bound to this one launch."""
    primary = sheet.get("primary")
    if (not isinstance(primary, dict) or primary.get("miner_type") != "imported"
            or sheet.get("secondary_mode", "integrated") != "integrated" or sheet.get("gpu_oc") is not None
            or record.get("flight_sheet_id") != sheet.get("flight_sheet_id")
            or record.get("version") != 8 or record.get("miner_type") != "imported"):
        raise ValueError("imported flight identity mismatch")
    spec = checked_flight(sheet, system, detached=bool(
        runtime and runtime.name in {"primary", "secondary"} and primary.get("device_indices")))
    dual_digest = dual_flight_digest(sheet) if sheet.get("secondary") is not None else None
    if record.get("dual_flight_sha256") != dual_digest:
        raise ValueError("dual flight identity mismatch")
    package = primary["miner_package"]
    # Resolve only the path already authenticated by verify_record(). The
    # flight's path is compared as data and must never be used to select a file.
    program = Path(record["executable"])
    root = packages_root.resolve(strict=True)
    slot = _verified_image(program, root, spec["platform"], spec["program_sha256"], runtime)
    if (record.get("adapter_sha256") != primary["extra_config"]["adapter_sha256"]
            or record.get("program_sha256") != spec["program_sha256"]
            or program.name != spec["executable"] or not isinstance(package.get("installed_path"), str)
            or Path(package["installed_path"]) != slot):
        raise ValueError("imported executable binding mismatch")
    marker = slot / ".rigpilot-package.json"
    info = marker.lstat()
    if (not stat.S_ISREG(info.st_mode) or is_link_or_reparse(info)
            or info.st_nlink != 1 or info.st_size > 65536):
        raise ValueError("invalid imported package marker")
    with marker.open("rb") as f:
        if not os.path.samestat(info, os.fstat(f.fileno())):
            raise ValueError("package marker replaced")
        installed = json.loads(f.read(65537))
    if (not isinstance(installed, dict) or installed.get("id") != package["id"]
            or installed.get("verified_archive_sha256_v1") != spec["archive_sha256"]):
        raise ValueError("imported package binding mismatch")
    return spec


def _srb_mapping(devices, inventory):
    """Map IDs from the restricted launch probe to unique host UUID and PCI tuples."""
    if not isinstance(devices, list) or not devices or len(devices) > 64:
        return {}
    if not isinstance(inventory, list) or not 1 <= len(inventory) <= 64:
        return {}
    indices, uuids, buses = set(), set(), {}
    for row in inventory:
        if not isinstance(row, dict) or row.get("vendor", "nvidia") != "nvidia":
            continue
        gpu, uid, pci = row.get("index"), row.get("uuid"), canonical_pci_id(row.get("pci_bus_id"))
        if (row.get("identity_status", "verified") != "verified"
                or type(gpu) is not int or not 0 <= gpu < 32 or gpu in indices
                or not isinstance(uid, str) or not re.fullmatch(r"GPU-[A-Za-z0-9-]{1,100}", uid)
                or uid.lower() in uuids or not pci or pci in buses):
            return {}
        indices.add(gpu)
        uuids.add(uid.lower())
        buses[pci] = gpu
    result = {}
    for pos, row in enumerate(devices):
        if not isinstance(row, dict) or row.get("vendor") != "nvidia":
            continue
        gpu = row.get("miner_id")
        pci = canonical_pci_id(row.get("pci_bus_id"))
        if (row.get("logical_index") != pos or type(gpu) is not int or not 0 <= gpu < 64
                or gpu in result or not pci or pci not in buses or buses[pci] in result.values()):
            return {}
        result[gpu] = buses[pci]
    return result


def collect(
    *, spec: dict, record: dict, status: dict, runtime: Path,
    process_factory: Callable[[int], Any], inventory: list[dict] | None,
    summary: dict, secondary_spec: dict | None = None, secondary_summary: dict | None = None,
) -> dict:
    """Project only validated numeric telemetry and the authorised flight's public fields."""
    if (type(status.get("version")) is not int or status["version"] != 1
            or status.get("state") != "running" or not _valid_port(status.get("api_port"))
            or type(status.get("pid")) is not int
            or status.get("miner_type") != "imported" or status.get("api_host") != _HOST
            or any(status.get(k) != record[k] for k in (
                "api_port", "pid", "started_at", "flight_sheet_id"))):
        raise ValueError("unconfirmed imported status")
    telemetry = spec["telemetry"]
    kind = telemetry["kind"]
    if kind == "pearl_log":
        now_ns = time.time_ns()
        raw, sampled = _LOG_WINDOW.sample(runtime, record, now_ns / _NS, telemetry["profile"]["max_age"],
                                          algorithm=spec["algorithm"], now_ns=now_ns)
    else:
        process = process_factory(record["pid"])
        if process.pid != record["pid"] or process.create_time() != record["create_time"]:
            raise ValueError("imported process changed")
        sampled = time.time()
        if spec.get("script_key") == "onezerominer":
            owner, owns = _onezero_owner(process, record)
            raw = _read_local_http(owner, record["api_port"], "/", SAMPLE_LIMITS[kind], owns)
        elif uses_srb_listener(spec):
            raw = sample_srb(process, record["api_port"], executable=record["executable"],
                                 create_time=record["create_time"], argv_sha256=record["argv_sha256"],
                                 recorded_pid=record["pid"])
        else:
            raw = _http_sample(process, record["api_port"], telemetry["path"], SAMPLE_LIMITS[kind])
    if sampled < record["create_time"]:
        raise ValueError("invalid imported sample time")
    # One verified HTTP response, potentially two different trusted profiles.
    # SRBMiner may report its GPU first even when the CPU is the primary.
    roles = [("primary", spec, summary)]
    if secondary_spec is not None:
        if (not record.get("dual_flight_sha256") or not secondary_summary
                or preset(spec) != "srbminer" or preset(secondary_spec) != "srbminer"):
            raise ValueError("unbound imported secondary")
        roles.append(("secondary", secondary_spec, secondary_summary))
    elif secondary_summary or record.get("dual_flight_sha256"):
        raise ValueError("missing imported secondary")
    now = time.time_ns() / _NS if kind == "pearl_log" else time.time()
    timestamp = datetime.fromtimestamp(sampled, timezone.utc).isoformat()
    rows, warnings = [], set()
    for role, adapter, fields in roles:
        gpu = adapter["resource"] == "gpu"
        context = dict(sampled_at=sampled, now=now, process_verified=True,
                       inventory=inventory if gpu else None)
        if kind == "hive_json":
            result = decode_hive(raw, **context)
        else:
            mapping = (_srb_mapping(status.get("gpu_mapping"), inventory)
                       if preset(adapter) == "srbminer" and gpu else None)
            result = normalize(adapter["telemetry"]["profile"], raw, roles={adapter["algorithm"]: role},
                               gpu_index_map=mapping,
                               check_xmrig_variant=(preset(adapter) == "xmrig"
                                                    and adapter["algorithm"] in ("rx/wow", "rx/arq")),
                               **context)
        if secondary_spec is not None and result["status"] in ("unmatched", "no_data"):
            continue
        matches = result["hashrate_details"]
        if (result["status"] != "ok" or len(matches) != 1 or matches[0].get("role") != role
                or matches[0]["algorithm"] != adapter["algorithm"].lower()):
            raise ValueError("invalid imported sample")
        row = matches[0]
        row["stats_updated_at"] = timestamp
        for key in ("coin", "pool_url"):
            if key in fields:
                row[key] = fields[key]
        rows.append(row)
        warnings.update(result.get("warnings", []))
    if not rows:
        raise ValueError("no matching script algorithms")
    gpu_status = ("not_applicable" if all(adapter["resource"] == "cpu" for _, adapter, _ in roles)
                  else "reported" if any(row.get("gpu_hashrates") for row in rows)
                  else "identity_unmatched" if "ambiguous_gpu_mapping" in warnings else "not_reported")
    if secondary_spec is None:
        row = rows[0]
        rate, unit, shares, proofs = row["hashrate"], row["hashrate_unit"], row["shares"], row.get("proofs")
    else:
        rate = {r["role"]: r["hashrate"] for r in rows if r["hashrate"] is not None} or None
        unit = "H/s" if rate else None
        counters = [r["shares"] for r in rows if r.get("shares")]
        shares = {k: sum(s[k] for s in counters) for k in ("accepted", "rejected")} if counters else None
        proofs = None
    return {
        "hashrate": rate, "hashrate_unit": unit, "hashrate_details": rows, "shares": shares, "proofs": proofs,
        "gpu_hashrate_status": gpu_status, "stats_updated_at": timestamp,
    }
