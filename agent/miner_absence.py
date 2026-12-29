"""Read-only absence checks. Never bind, control or stop a process here."""

from __future__ import annotations

import ctypes
import logging
import os
import platform
import socket
import struct
import time
from pathlib import Path
from typing import Any, Callable

import psutil

LOGGER = logging.getLogger(__name__)
MINER_NAME_CONFLICT = "managed miner identity is ambiguous"
MINER_PORT_CONFLICT = "previous managed miner API is still listening"
MINER_SCAN_INCOMPLETE = "managed miner absence could not be verified"

_PROCESS_LIMIT = 8192
_PROBE_ERRORS = (psutil.Error, OSError, TypeError, ValueError, AttributeError,
                 RuntimeError, OverflowError, StopIteration)
_last_notice: dict[tuple[str, str], float] = {}


def _notice(result: str, reason: str) -> None:
    # Do not log process names, full exceptions, paths or command lines.
    key = result, reason
    now = time.monotonic()
    if now - _last_notice.get(key, -60.0) >= 60:
        _last_notice[key] = now
        LOGGER.log(logging.INFO if result == "clear" else logging.WARNING,
                   "Miner absence check: %s (%s)", result, reason,
                   extra={"event": "miner_absence_check", "outcome": result, "reason": reason})


def incomplete(reason: str) -> str:
    _notice("inconclusive", reason)
    return f"{MINER_SCAN_INCOMPLETE} ({reason})"


def _windows_process_names() -> dict[int, str]:
    """Tool Help snapshots read image names without opening protected processes."""
    from ctypes import wintypes as w

    class Entry(ctypes.Structure):
        _fields_ = [
            ("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
            ("heap", ctypes.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
            ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
            ("image", w.WCHAR * 260),
        ]

    kernel = ctypes.WinDLL("kernel32.dll", use_last_error=True, winmode=0x800)
    create = kernel.CreateToolhelp32Snapshot
    create.argtypes, create.restype = (w.DWORD, w.DWORD), w.HANDLE
    first, following = kernel.Process32FirstW, kernel.Process32NextW
    for function in (first, following):
        function.argtypes, function.restype = (w.HANDLE, ctypes.POINTER(Entry)), w.BOOL
    close = kernel.CloseHandle
    close.argtypes, close.restype = (w.HANDLE,), w.BOOL
    snapshot = create(0x2, 0)  # TH32CS_SNAPPROCESS
    if snapshot in (None, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    names: dict[int, str] = {}
    try:
        item = Entry()
        item.size = ctypes.sizeof(item)
        ok = first(snapshot, ctypes.byref(item))
        while ok:
            if len(names) >= _PROCESS_LIMIT or item.pid in names or not item.image:
                raise ValueError("incomplete process snapshot")
            names[item.pid] = item.image
            ok = following(snapshot, ctypes.byref(item))
        if ctypes.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        close(snapshot)
    return names


def _linux_process_names() -> dict[int, str]:
    """Read kernel task names in this PID namespace without consulting psutil."""
    proc = Path("/proc")
    mounts = [row.split() for row in (proc / "mounts").read_text().splitlines()]
    views = [row[3] for row in mounts if len(row) >= 4 and row[1:3] == ["/proc", "proc"]]
    if len(views) != 1 or any(k.startswith("hidepid=") and k != "hidepid=0"
                              for k in views[0].split(",")):
        raise OSError("restricted procfs")
    names = {}
    for p in proc.iterdir():
        if p.name.isdecimal():
            name = (p / "comm").read_bytes().removesuffix(b"\n")
            if len(names) >= _PROCESS_LIMIT or not name:
                raise ValueError("incomplete process snapshot")
            names[int(p.name)] = os.fsdecode(name)
    return names


def _native_names(system: str) -> dict[int, str]:
    if system == "Windows" and os.name == "nt":
        return _windows_process_names()
    if system == "Linux" and platform.system() == "Linux":
        return _linux_process_names()
    raise OSError("unsupported process namespace")


def _windows_listening(port: int) -> bool:
    """Use the system IPv4/IPv6 TCP listener tables without connecting to the API."""
    from ctypes import wintypes as w
    api = ctypes.WinDLL("iphlpapi.dll", use_last_error=True, winmode=0x800)
    query = api.GetExtendedTcpTable
    query.argtypes = (ctypes.c_void_p, ctypes.POINTER(w.DWORD), w.BOOL, w.ULONG, w.DWORD, w.ULONG)
    query.restype = w.DWORD
    # TCP_TABLE_OWNER_PID_LISTENER. Sizes and local-port offsets of
    # MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID, all DWORD aligned.
    for family, stride, port_offset in ((socket.AF_INET, 24, 8), (socket.AF_INET6, 56, 20)):
        length = w.DWORD()
        buffer = None
        for _ in range(3):
            rc = query(buffer, ctypes.byref(length), False, family, 3, 0)
            if rc == 122 and 4 <= length.value <= 8 * 1024 * 1024:  # insufficient buffer
                buffer = ctypes.create_string_buffer(length.value)
                continue
            if rc or buffer is None or not 4 <= length.value <= len(buffer):
                raise OSError("listener snapshot unavailable")
            count, = struct.unpack_from("<I", buffer)
            if 4 + stride * count > length.value:
                raise ValueError("truncated listener snapshot")
            if any(struct.unpack_from("!H", buffer, 4 + n * stride + port_offset)[0] == port
                   for n in range(count)):
                return True
            break
        else:
            raise OSError("listener table changed repeatedly")
    return False


def _linux_listening(port: int) -> bool:
    for table in ("tcp", "tcp6"):
        try:
            fp = (Path("/proc/net") / table).open("rb")
        except FileNotFoundError:
            if table == "tcp6" and not Path("/proc/net/if_inet6").exists():
                continue
            raise
        with fp:
            if b"local_address" not in fp.readline():
                raise ValueError("invalid listener header")
            for n, line in enumerate(fp):
                fields = line.split()
                if n >= 131072 or len(fields) < 4 or b":" not in fields[1]:
                    raise ValueError("invalid listener snapshot")
                if fields[3] == b"0A" and int(fields[1].split(b":")[1], 16) == port:
                    return True
    return False


def _native_listening(system: str, port: int) -> bool:
    if system == "Windows" and os.name == "nt":
        return _windows_listening(port)
    if system == "Linux" and platform.system() == "Linux":
        return _linux_listening(port)
    raise OSError("unsupported listener namespace")


def _problem(exc: BaseException) -> str:
    if isinstance(exc, (psutil.AccessDenied, PermissionError)):
        return "access denied"
    if isinstance(exc, (psutil.NoSuchProcess, FileNotFoundError)):
        return "process changed"
    return "read failed"


def _targets(names: tuple[str, ...], system: str) -> set[str]:
    targets = {name.casefold() for name in names}
    if system == "Linux":
        # Linux task names can be truncated to 15 bytes, not 15 characters.
        targets.update(os.fsdecode(os.fsencode(name)[:15]).casefold() for name in names)
    return targets


def _corroborate(targets: set[str], system: str, unresolved: set[int], issue: str) -> str | None:
    try:
        names = _native_names(system)
        if any(n.casefold() in targets for n in names.values()):
            return MINER_NAME_CONFLICT
        if os.getpid() not in names or not unresolved.issubset(names) or not all(names.values()):
            return incomplete(f"process scan: {issue}, incomplete system snapshot")
    except _PROBE_ERRORS as exc:
        return incomplete(f"process scan: {issue}, system check: {_problem(exc)}")
    _notice("clear", f"process scan: {issue}, system check passed")
    return None


def unrelated_names_confirmed(executable_name: str, unresolved: set[int]) -> bool:
    """A partial replacement scan can only prove absence, never ownership."""
    system = platform.system()
    return not _corroborate(_targets((executable_name,), system), system, unresolved,
                            "unreadable process name")


def _process_issue(targets: set[str], system: str, enumerate_processes: Callable[[], Any]) -> str | None:
    # A partial pass must not mask a later positive match. Never accept a
    # missing name on the strength of an unrelated or incomplete snapshot.
    for _ in range(2):
        unresolved: set[int] = set()
        issue = None
        try:
            for index, process in enumerate(enumerate_processes()):
                if index >= _PROCESS_LIMIT:
                    return incomplete("process limit exceeded")
                try:
                    name = process.name()
                except psutil.NoSuchProcess:
                    issue = "process changed"
                    continue
                except _PROBE_ERRORS as exc:
                    issue = _problem(exc)
                    name = None
                if not isinstance(name, str) or not name:
                    pid = getattr(process, "pid", None)
                    if type(pid) is not int or pid < 0:
                        return incomplete("process identity unavailable")
                    unresolved.add(pid)
                    issue = issue or "empty process name"
                elif name.casefold() in targets:
                    try:
                        if process.is_running() and process.status() != psutil.STATUS_ZOMBIE:
                            return MINER_NAME_CONFLICT
                    except psutil.NoSuchProcess:
                        issue = "process changed"
                    except _PROBE_ERRORS:
                        return MINER_NAME_CONFLICT
        except _PROBE_ERRORS as exc:
            issue = _problem(exc)
        if not issue:
            return None

    return _corroborate(targets, system, unresolved, issue)


def listener_issue(port: int, system: str) -> str | None:
    for _ in range(2):
        try:
            for conn in psutil.net_connections(kind="tcp"):
                if conn.status == psutil.CONN_LISTEN and conn.laddr.port == port:
                    return MINER_PORT_CONFLICT
            return None
        except _PROBE_ERRORS as exc:
            issue = _problem(exc)
    try:
        if _native_listening(system, port):
            return MINER_PORT_CONFLICT
    except _PROBE_ERRORS as exc:
        return incomplete(f"listener scan: {issue}, system check: {_problem(exc)}")
    _notice("clear", f"listener scan: {issue}, system check passed")
    return None


def absence_issue(
    names: tuple[str, ...], port: int | None, system: str, process_iter_factory: Callable[[], Any],
) -> str | None:
    process = _process_issue(_targets(names, system), system, process_iter_factory)
    if process == MINER_NAME_CONFLICT:
        _notice("blocked", "live same-name process")
        return process
    listener = listener_issue(port, system) if port is not None else None
    if listener == MINER_PORT_CONFLICT:
        _notice("blocked", "occupied API port")
        return listener
    return process or listener

