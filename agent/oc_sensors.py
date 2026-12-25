"""UUID-bound NVIDIA observations and narrowly scoped OC safety operations.

All probes are synchronous. The OC worker, never the heartbeat sender, owns
the schedule. Optional fields are absent when unsupported; in particular a
configured power limit is not a substitute for the effective power limit.
"""
from __future__ import annotations

import ctypes as C
from datetime import datetime
import json
import math
import os
from pathlib import PureWindowsPath
import platform
import re
import subprocess
import time
from typing import Any
import xml.etree.ElementTree as ET

from .external_process import external_process_environment
from .gpu_oc import (
    GpuOcError, NvmlGpuOcBackend, _GPU_FAN_SAFE_MIN_PERCENT,
    _GPU_FAN_SAFE_MAX_PERCENT, _NVML_HARDWARE_FAULT_CODES,
)
from .nvidia_memory_linux import _PciInfo, _bdf


class _Utilization(C.Structure):
    _fields_ = [("gpu", C.c_uint), ("memory", C.c_uint)]


# Numeric values follow nvmlValueType_t. C unsigned long differs on Windows.
_VALUE_TYPES = (
    ("d", C.c_double), ("ui", C.c_uint), ("ul", C.c_ulong),
    ("ull", C.c_ulonglong), ("ll", C.c_longlong), ("i", C.c_int),
    ("us", C.c_ushort),
)


class _Value(C.Union):
    _fields_ = list(_VALUE_TYPES)


class _FieldValue(C.Structure):
    """Public nvmlFieldValue_t layout on x86-64 Windows and Linux."""
    _fields_ = [
        ("fieldId", C.c_uint), ("scopeId", C.c_uint),
        ("timestamp", C.c_longlong), ("latencyUsec", C.c_longlong),
        ("valueType", C.c_int), ("nvmlReturn", C.c_int), ("value", _Value),
    ]


_MEMORY_TEMP = 82  # NVML_FI_DEV_MEMORY_TEMP


def _optional(
    backend: NvmlGpuOcBackend, name: str, handle: C.c_void_p, *outputs: Any,
    selector: C.c_int | C.c_uint | None = None,
) -> bool:
    """Read a public NVML symbol. Never convert a GPU fault to an absent field."""
    args = [handle] if selector is None else [handle, selector]
    argtypes = [type(a) for a in args] + [C.POINTER(type(a)) for a in outputs]
    query = backend._optional_function(name, argtypes, C.c_int)
    if query is None:
        return False
    code = int(query(*args, *(C.byref(a) for a in outputs)))
    if code in _NVML_HARDWARE_FAULT_CODES:
        backend._check(code, name)
    return code == 0


def _memory_temperature(backend: NvmlGpuOcBackend, handle: C.c_void_p) -> float | None:
    if C.sizeof(_FieldValue) != 40 or _FieldValue.value.offset != 32:
        return None
    # The function can succeed even if a single field failed. Do not inspect
    # the union until both statuses and the driver's type tag are valid.
    field = _FieldValue(fieldId=_MEMORY_TEMP, nvmlReturn=-1)
    if not _optional(backend, "nvmlDeviceGetFieldValues", handle, field, selector=C.c_int(1)):
        return None
    if field.nvmlReturn in _NVML_HARDWARE_FAULT_CODES:
        backend._check(field.nvmlReturn, "read GPU memory temperature")
    if (field.nvmlReturn != 0 or field.fieldId != _MEMORY_TEMP or field.scopeId
            or not 0 <= field.valueType < len(_VALUE_TYPES)
            or not -1 <= time.time() - field.timestamp / 1e6 <= 30):
        return None
    value = getattr(field.value, _VALUE_TYPES[field.valueType][0])
    return value if 0 < value <= 150 else None


def _sample_fans(backend: NvmlGpuOcBackend, handle: C.c_void_p, index: int,
                 observed: dict[str, Any]) -> None:
    count, speed = C.c_uint(), C.c_uint()
    if not _optional(backend, "nvmlDeviceGetNumFans", handle, count):
        if _optional(backend, "nvmlDeviceGetFanSpeed", handle, speed) and speed.value <= 100:
            observed["fan_percent"] = speed.value
        return
    if not 1 <= count.value <= 32:
        return
    speeds = []
    for fan in range(count.value):
        if not _optional(backend, "nvmlDeviceGetFanSpeed_v2", handle, speed, selector=C.c_uint(fan)):
            return
        speeds.append(speed.value)
    if max(speeds) <= 100:
        observed["fan_percent"] = max(speeds)
    # The reported speed may differ from the manual target during a ramp.
    target = backend._manual_fan_target({"index": index, "handle": handle, "fan_count": count.value})
    if target is not None and 0 <= target <= 100:
        observed["fan_target_percent"] = target
    low, high = C.c_uint(), C.c_uint()
    if (getattr(backend.library, "nvmlDeviceSetFanSpeed_v2", None) is not None
            and getattr(backend.library, "nvmlDeviceSetDefaultFanSpeed_v2", None) is not None
            and _optional(backend, "nvmlDeviceGetMinMaxFanSpeed", handle, low, high)
            and max(_GPU_FAN_SAFE_MIN_PERCENT, low.value) <= high.value <= _GPU_FAN_SAFE_MAX_PERCENT):
        observed["fan_min_percent"] = max(_GPU_FAN_SAFE_MIN_PERCENT, low.value)
        observed["fan_max_percent"] = high.value


def sample_gpu(backend: NvmlGpuOcBackend, index: int, gpu_uuid: str) -> dict[str, Any]:
    """Read one physical GPU. Keep a single verified handle for the whole sample."""
    backend._validate_expected_uuid(index, gpu_uuid)
    backend._check(backend._init(), "initialize NVML")
    try:
        handle = backend._device(index)
        backend._verify_handle_uuid(handle, index, gpu_uuid)
        observed: dict[str, Any] = backend._read_oc_values(handle, {"index": index}, full_sample=True)
        # Ignore out-of-band sentinel values even on a successful driver return.
        for key, value in list(observed.items()):
            if (key.endswith("_w") and value > 20_000) or (
                key.endswith("_mhz") and abs(value) > 100_000
            ):
                del observed[key]
        pci = _PciInfo()
        if _optional(backend, "nvmlDeviceGetPciInfo_v3", handle, pci):
            try:
                observed["pci_bus_id"] = _bdf(pci.bus_id.decode("ascii"))
            except ValueError:
                pass
        version = C.create_string_buffer(128)
        query = backend._optional_function(
            "nvmlSystemGetDriverVersion", [C.POINTER(C.c_char), C.c_uint], C.c_int,
        )
        if query is not None:
            code = int(query(version, C.c_uint(len(version))))
            if code in _NVML_HARDWARE_FAULT_CODES:
                backend._check(code, "read NVIDIA driver version")
            if code == 0 and re.fullmatch(rb"[0-9]+(?:\.[0-9]+){1,4}", version.value):
                observed["driver_version"] = version.value.decode("ascii")
        utilization = _Utilization()
        if (_optional(backend, "nvmlDeviceGetUtilizationRates", handle, utilization)
                and utilization.gpu <= 100):
            observed["utilization_percent"] = utilization.gpu
        temperature = C.c_uint()
        if (_optional(backend, "nvmlDeviceGetTemperature", handle, temperature, selector=C.c_uint(0))
                and 0 < temperature.value <= 150):
            observed["temperature_c"] = temperature.value
        memory = _memory_temperature(backend, handle)
        if memory is not None:
            observed["memory_temperature_c"] = memory
        _sample_fans(backend, handle, index, observed)
        backend._verify_handle_uuid(handle, index, gpu_uuid)
        return observed
    finally:
        backend._shutdown()


def set_fan(backend: NvmlGpuOcBackend, index: int, gpu_uuid: str, percent: int | None) -> None:
    """Set only fans under the caller's ownership, or release them to firmware."""
    backend._validate_expected_uuid(index, gpu_uuid)
    if percent is None:
        backend.release_fan_control(index, gpu_uuid)
        return
    if type(percent) is not int or not _GPU_FAN_SAFE_MIN_PERCENT <= percent <= _GPU_FAN_SAFE_MAX_PERCENT:
        raise GpuOcError("invalid fan target")
    # Use normal same-handle UUID checks, hardware bounds and per-fan rollback.
    backend.apply([{"index": index, "_expected_gpu_uuid": gpu_uuid, "fan_percent": percent}])


_MAX_EVENT_BYTES = 512 * 1024
_MAX_LOOKBACK_SECONDS = 300
_PCI = r"(?:[0-9a-f]{8}|[0-9a-f]{4}):[0-9a-f]{2}:[0-9a-f]{2}(?:\.[0-7])?"
_XID = re.compile(rf"^NVRM:\s*Xid\s*\(PCI:({_PCI})\)\s*:\s*(\d{{1,3}})\b", re.I)
_RESET_REQUEST = re.compile(
    r"\bto\s+(?:(?:0x[0-9a-f]+|\d+)\s*\(\s*)?"
    r"(?:(?:GPU Reset|Node Reboot) Required|Drain and Reset)\b", re.I,
)
_WINDOWS_PCI = re.compile(rf"\bPCI[:= ]+({_PCI})(?![a-z0-9.])", re.I)
_TDR = re.compile(r"\b(?:UCodeReset|BusReset|Resetting|Reset)\s+TDR\b|\bTDR\s+(?:occurred|detected|reset|resetting|restarting)\b", re.I)


def _event(at: float, code: str, address: str | None) -> dict[str, Any]:
    event: dict[str, Any] = {"at": at, "code": code, "pci_bus_id": None}
    if address:
        try:
            if "." in address:
                event["pci_bus_id"] = _bdf(address)
            else:
                # Kernel Xid messages often omit the PCI function. Do not
                # assume function zero or convert a GPU ordinal into a BDF.
                event["pci_slot"] = _bdf(address + ".0").rsplit(".", 1)[0]
        except ValueError:
            pass
    return event


def _linux_events(raw: bytes) -> list[dict[str, Any]]:
    events = []
    for line in raw.splitlines()[:64]:
        try:
            row = json.loads(line)
            if not isinstance(row, dict) or not isinstance(row.get("MESSAGE"), str):
                continue
            at = int(row["__REALTIME_TIMESTAMP"]) / 1e6
        except (KeyError, ValueError, TypeError, OverflowError, RecursionError):
            continue
        text = row["MESSAGE"]
        match = _XID.match(text)
        if not match:
            continue
        xid = int(match[2])
        # Confirmed ECC, bus-loss and GSP failures. 154 on its own only
        # records a change in the recommended action, possibly back to None.
        if xid in (48, 79, 95, 119, 120, 140) or (xid == 154 and _RESET_REQUEST.search(text)):
            events.append(_event(at, f"xid_{xid}", match[1]))
    return events


def _windows_events(raw: bytes) -> list[dict[str, Any]]:
    # wevtutil /uni:true uses UTF-16LE with or without a BOM. /e:Events
    # wraps a bounded set of records in one XML document.
    encoding = "utf-16-le" if raw.startswith(b"\xff\xfe") or b"\0" in raw[:16] else "utf-8-sig"
    document = raw.decode(encoding)
    if "<!DOCTYPE" in document.upper():
        return []
    root = ET.fromstring(document)
    events = []
    for item in list(root)[:64]:
        system = item.find("{*}System")
        if system is None:
            continue
        provider = system.find("{*}Provider")
        created = system.find("{*}TimeCreated")
        if provider is None or created is None:
            continue
        source = provider.get("Name", "").casefold()
        event_id = system.findtext("{*}EventID")
        details = " ".join(data.text or "" for data in item.findall("{*}EventData/{*}Data"))
        if source == "nvlddmkm" and event_id in {"14", "153"}:
            if not _TDR.search(details):
                continue
        elif source != "display" or event_id != "4101" or not re.search(r"\bnvlddmkm\b", details, re.I):
            continue
        stamp = created.get("SystemTime", "")
        if not stamp.endswith("Z"):
            continue
        # Event XML uses 100 ns precision, Python 3.10 accepts at most six digits.
        stamp = re.sub(r"(\.\d{6})\d+Z$", r"\1Z", stamp)
        try:
            at = datetime.fromisoformat(stamp[:-1] + "+00:00").timestamp()
        except (ValueError, OverflowError, OSError):
            continue
        addresses = set(_WINDOWS_PCI.findall(details.lower()))
        events.append(_event(at, "nvidia_tdr", addresses.pop() if len(addresses) == 1 else None))
    return events


def reset_events(since: float) -> list[dict[str, Any]]:
    """Return recent fault evidence only, never raw system logs or guessed IDs."""
    now = time.time()
    if type(since) not in (float, int) or not 0 <= since < now:
        return []
    since = max(since, now - _MAX_LOOKBACK_SECONDS)
    system = platform.system()
    if system == "Linux":
        argv = [
            "/usr/bin/journalctl", "--dmesg", "--no-pager", "--quiet",
            "--output=json", "--output-fields=MESSAGE", "--grep=NVRM:.*Xid",
            "--lines=64", f"--since=@{math.floor(since)}",
        ]
    elif system == "Windows":
        root = PureWindowsPath(os.environ.get("SystemRoot", ""))
        if not root.is_absolute() or len(root.drive) != 2:
            return []
        age = math.ceil((now - since) * 1000) + 2000
        query = ("*[System[((Provider[@Name='nvlddmkm'] and (EventID=14 or EventID=153))"
                 " or (Provider[@Name='Display'] and EventID=4101))"
                 f" and TimeCreated[timediff(@SystemTime) <= {age}]]]")
        argv = [
            str(root / "System32" / "wevtutil.exe"), "qe", "System",
            "/f:xml", "/e:Events", "/uni:true", "/rd:true", "/c:64", "/q:" + query,
        ]
    else:
        return []
    try:
        response = subprocess.run(
            argv, env=external_process_environment(system), stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3, shell=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if system == "Windows" else 0,
        )
        if response.returncode or not 0 < len(response.stdout) <= _MAX_EVENT_BYTES:
            return []
        rows = _windows_events(response.stdout) if system == "Windows" else _linux_events(response.stdout)
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, ET.ParseError, RecursionError):
        return []
    results = []
    previous: dict[tuple[str, str | None], float] = {}
    for row in sorted(rows, key=lambda x: x["at"]):
        at = row["at"]
        if not since < at <= now:
            continue
        # A single TDR produces several adjacent messages. Count it once.
        key = (row["code"], row["pci_bus_id"] or row.get("pci_slot"))
        if row["code"] == "nvidia_tdr" and at - previous.get(key, -math.inf) < 2:
            continue
        previous[key] = at
        results.append(row)
    return results
