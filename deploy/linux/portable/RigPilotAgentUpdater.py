#!/usr/bin/env python3
# RigPilot-Bootstrap: 2
"""Fixed Bootstrap v2 updater for the installed Ubuntu Agent (v1 wire format).

The downloaded release is data, never update logic.  This root-owned helper
validates the staged bundle and copies only ``RigPilotAgent`` into a new
version slot.  In particular, a launcher or updater included for fresh/manual
installation is never copied over the installed trust anchors.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import time
from typing import Any


SCHEMA_VERSION = 1
FIXED_PROGRAM_ROOT = Path("/opt/rigpilot-agent")
FIXED_DATA_ROOT = Path("/var/lib/rigpilot-agent")
ACTIVE_VERSION_NAME = "active-version"
PENDING_NAME = "pending-update.json"
UPDATER_STATE_NAME = "updater-state.json"
UPDATE_LOCK = Path("/run/lock/rigpilot-agent-update.lock")
SERVICE = "rigpilot-agent.service"
PROBE = "bootstrap-maintenance.json"
ACK = "bootstrap-confirmed.json"
MANIFEST_NAME = "agent-release.json"
IMMUTABLE_V1_COMPONENTS = frozenset(
    {"RigPilotAgentLauncher.sh", "RigPilotAgentUpdater.py"}
)
VERSION_RE = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
ACTIVATION_RE = re.compile(r"^[0-9a-f]{32}$")
UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)
DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
MAX_MANIFEST_BYTES = 2 * 1024 * 1024
CONFIRMATION_SECONDS = 90
AGENT_EXIT_SECONDS = 120
# The notify unit can retain a dead MainPID until WatchdogSec + RestartSec.
# Neither that transition nor a slow launcher consumes the heartbeat window.
SERVICE_DRAIN_SECONDS = 135
SERVICE_START_SECONDS = 120
MAX_RECOVERY_ATTEMPTS = 5
UPDATE_LOCK_WAIT_SECONDS = 20
# A board without RTC power restarts with its
# wall clock behind the durable mtime of files this updater itself wrote.
# Anything beyond this tolerance proves the clock moved backwards, so the
# stored wall-clock deadline can only be reached after NTP; recovery must not
# depend on network time.
CLOCK_RESET_TOLERANCE_SECONDS = 5.0


class UpdateFailure(RuntimeError):
    pass


def _version_tuple(value: str) -> tuple[int, int, int]:
    match = VERSION_RE.fullmatch(value)
    if match is None:
        raise UpdateFailure("Agent version is invalid")
    return tuple(int(part) for part in match.groups())  # type: ignore[return-value]


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _plain(path: Path, *, directory: bool, root_owned: bool = True) -> os.stat_result:
    try:
        info = path.lstat()
    except OSError as exc:
        raise UpdateFailure(f"required path is unavailable: {path}") from exc
    expected = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    if not expected or (not directory and info.st_nlink != 1):
        raise UpdateFailure(f"path is not a plain {'directory' if directory else 'file'}: {path}")
    if root_owned and (info.st_uid != 0 or info.st_mode & 0o022):
        raise UpdateFailure(f"trusted path is not protected by root ownership: {path}")
    return info


def _fixed_roots(program_root: str, data_root: str) -> tuple[Path, Path]:
    program = Path(program_root)
    data = Path(data_root)
    if program != FIXED_PROGRAM_ROOT or data != FIXED_DATA_ROOT:
        raise UpdateFailure("the Linux updater requires the fixed installation roots")
    for parent in set(program.parents) | set(data.parents):
        _plain(parent, directory=True)
    _plain(program, directory=True)
    _plain(program / "versions", directory=True)
    # Runtime data is writable by the root Agent, so only its type/owner is a
    # trust decision; mode 0700 is enforced by Install.sh.
    data_info = _plain(data, directory=True, root_owned=False)
    if data_info.st_uid != 0 or data_info.st_mode & 0o077:
        raise UpdateFailure("Agent data root permissions are unsafe")
    for name in IMMUTABLE_V1_COMPONENTS:
        _plain(program / name, directory=False)
    for directory in ("agent-updates", "agent-updates/staged", "agent-updates/confirmations",
                      "agent-updates/reported"):
        if os.path.lexists(data / directory):
            _plain(data / directory, directory=True)
    return program, data


def _safe_relative(name: str) -> str:
    if not name or "\\" in name or "\x00" in name:
        raise UpdateFailure("release manifest contains an unsafe path")
    path = PurePosixPath(name)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise UpdateFailure("release manifest contains an unsafe path")
    if any(len(part) > 255 or any(ord(char) < 32 for char in part) for part in path.parts):
        raise UpdateFailure("release manifest contains an unsafe path")
    return path.as_posix()


def _bundle_files(bundle: Path) -> dict[str, Path]:
    files: dict[str, Path] = {}
    for parent, directories, names in os.walk(bundle, followlinks=False):
        parent_path = Path(parent)
        if directories:
            raise UpdateFailure("online update payload must not contain subdirectories")
        for name in names:
            candidate = parent_path / name
            info = candidate.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise UpdateFailure("staged release contains a link or special file")
            relative = candidate.relative_to(bundle).as_posix()
            if relative in files:
                raise UpdateFailure("staged release contains duplicate files")
            files[relative] = candidate
    return files


def verify_bundle(bundle: Path, expected_version: str) -> dict[str, Path]:
    _plain(bundle, directory=True, root_owned=False)
    actual = _bundle_files(bundle)
    manifest_path = actual.get(MANIFEST_NAME)
    if manifest_path is None:
        raise UpdateFailure("staged release metadata is incomplete")
    if manifest_path.stat().st_size > MAX_MANIFEST_BYTES:
        raise UpdateFailure("staged release manifest is too large")
    try:
        def no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
            value: dict[str, Any] = {}
            for key, item in pairs:
                if key in value:
                    raise ValueError("duplicate JSON field")
                value[key] = item
            return value

        manifest = json.loads(
            manifest_path.read_text(encoding="utf-8"),
            object_pairs_hook=no_duplicates,
        )
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        raise UpdateFailure("staged release manifest is invalid") from exc
    if not isinstance(manifest, dict) or set(manifest) != {
        "schema_version", "version", "platform", "architecture", "files"
    }:
        raise UpdateFailure("staged release manifest fields are invalid")
    if (
        isinstance(manifest.get("schema_version"), bool)
        or manifest.get("schema_version") != SCHEMA_VERSION
        or manifest.get("version") != expected_version
        or manifest.get("platform") != "linux"
        or manifest.get("architecture") != "x86_64"
        or not isinstance(manifest.get("files"), dict)
    ):
        raise UpdateFailure("staged release manifest does not match this update")
    declared: dict[str, str] = {}
    for raw_name, raw_digest in manifest["files"].items():
        if not isinstance(raw_name, str) or not isinstance(raw_digest, str):
            raise UpdateFailure("staged release manifest entry is invalid")
        name = _safe_relative(raw_name)
        if name != raw_name or name == MANIFEST_NAME or not DIGEST_RE.fullmatch(raw_digest):
            raise UpdateFailure("staged release manifest entry is invalid")
        declared[name] = raw_digest
    if set(actual) & IMMUTABLE_V1_COMPONENTS:
        raise UpdateFailure("online release may not contain fixed update helpers")
    if set(actual) != {MANIFEST_NAME, "RigPilotAgent"} or set(declared) != {"RigPilotAgent"}:
        raise UpdateFailure("staged release files do not exactly match its manifest")
    for name, digest in declared.items():
        if _sha256(actual[name]) != digest:
            raise UpdateFailure(f"staged release file failed SHA-256 verification: {name}")

    return actual


def _atomic_bytes(path: Path, value: bytes, mode: int = 0o600) -> None:
    temporary = path.with_name(f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(value)
            handle.flush()
            os.fsync(handle.fileno())
        os.chown(temporary, 0, 0)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
        _fsync_directory(path.parent)
    finally:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass


def _fsync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _atomic_json(path: Path, value: dict[str, Any]) -> None:
    _atomic_bytes(
        path,
        (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"),
    )


def _read_version(path: Path) -> str:
    if _plain(path, directory=False).st_size > 64:
        raise UpdateFailure("active Agent version is oversized")
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise UpdateFailure("cannot read active Agent version") from exc
    try:
        value = raw.decode("ascii")
    except UnicodeError as exc:
        raise UpdateFailure("active Agent version is invalid") from exc
    if not value.endswith("\n") or value.count("\n") != 1:
        raise UpdateFailure("active Agent version is invalid")
    version = value[:-1]
    if VERSION_RE.fullmatch(version) is None:
        raise UpdateFailure("active Agent version is invalid")
    return version


def _write_active(program: Path, version: str) -> None:
    _atomic_bytes(program / ACTIVE_VERSION_NAME, f"{version}\n".encode("ascii"), 0o644)


def _run_systemctl(*arguments: str, check: bool = True, timeout: float = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["/usr/bin/systemctl", *arguments],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=check,
    )


def _result_path(data: Path, activation_id: str) -> Path:
    return data / "agent-updates" / "staged" / activation_id / "activation-result.json"


def _trace(job: Path, step: str, **fields: Any) -> None:
    """A small local timeline survives removal of the staged bytes and updater.log."""
    try:
        flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(job / "bootstrap-events.jsonl", flags, 0o600), "ab") as stream:
            info = os.fstat(stream.fileno())
            if (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size < 16384
                    and info.st_uid == 0 and not info.st_mode & 0o077):
                record = {"time": time.time(), "monotonic": time.monotonic(), "step": step, **fields}
                stream.write((json.dumps(record, separators=(",", ":")) + "\n").encode("ascii"))
    except OSError:
        pass  # A full diagnostic volume must not prevent rollback.


def _cleanup_staged_payload(data: Path, pending: dict[str, Any]) -> None:
    job = data / "agent-updates" / "staged" / pending["activation_id"]
    _plain(job, directory=True, root_owned=False)
    for name in (
        "release.tar.gz",
        "updater.log",
        "updater-ready.json",
        "activation-arm.json",
        "activation-abort.json",
    ):
        path = job / name
        if not os.path.lexists(path):
            continue
        _plain(path, directory=False, root_owned=False)
        path.unlink()
    bundle = job / "bundle"
    if os.path.lexists(bundle):
        _plain(bundle, directory=True, root_owned=False)
        # verify_bundle already established that the online bundle has no
        # nested directories or special entries.  Re-check before deletion so
        # cleanup never follows a post-validation link.
        _bundle_files(bundle)
        shutil.rmtree(bundle)
    _fsync_directory(job)


def _write_result(data: Path, pending: dict[str, Any], status: str, error: str | None = None) -> None:
    value: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "status": status,
        "version": pending["version"],
        "activation_id": pending["activation_id"],
        "command_id": pending["command_id"],
        "agent_id": pending["agent_id"],
    }
    if status == "succeeded":
        value.update(stable_launcher_retained=True, stable_updater_retained=True)
    elif error is not None:
        value["error"] = error[:2048]
    _atomic_json(_result_path(data, pending["activation_id"]), value)


def _confirmation_valid(data: Path, pending: dict[str, Any]) -> bool:
    path = data / "agent-updates" / "confirmations" / f"{pending['activation_id']}.json"
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 32_768:
            return False
        value = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, UnicodeError, json.JSONDecodeError):
        return False
    return (
        isinstance(value, dict)
        and value.get("schema_version") == SCHEMA_VERSION
        and value.get("activation_id") == pending["activation_id"]
        and value.get("command_id") == pending["command_id"]
        and value.get("agent_id") == pending["agent_id"]
        and value.get("version") == pending["version"]
        and isinstance(value.get("health_heartbeats"), int)
        and not isinstance(value.get("health_heartbeats"), bool)
        and value["health_heartbeats"] >= 2
    )


def _reported_valid(data: Path, pending: dict[str, Any]) -> bool:
    path = data / "agent-updates" / "reported" / f"{pending['activation_id']}.json"
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 32_768:
            return False
        value = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, UnicodeError, json.JSONDecodeError):
        return False
    return value == {
        "schema_version": SCHEMA_VERSION,
        "activation_id": pending["activation_id"],
        "command_id": pending["command_id"],
        "version": pending["version"],
        "agent_id": pending["agent_id"],
        "reported": True,
    }


_ABANDONED_SLOT_RE = re.compile(
    r"^\.(?:incoming|rolled-back)-"
    r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-[0-9a-f]{32}$"
)


def _reclaim_abandoned_slots(program: Path) -> None:
    """Reclaim update staging/quarantine slots a concluded update left behind.

    A rollback deliberately preserves the failed ``.rolled-back-*`` slot and a
    hard-crashed activation can leave an orphaned ``.incoming-*`` staging slot.
    Without reclamation each failed attempt permanently consumed roughly twice
    the package size.  The next activation's staging phase reclaims every
    leftover, so at most one abandoned slot set exists at any time.  This is
    best-effort disk hygiene: failures are ignored and never gate an otherwise
    healthy activation.
    """

    try:
        entries = list((program / "versions").iterdir())
    except OSError:
        return
    for entry in entries:
        if _ABANDONED_SLOT_RE.fullmatch(entry.name) is None:
            continue
        try:
            info = entry.lstat()
            # lstat-based S_ISDIR already excludes symlinks and special files.
            if stat.S_ISDIR(info.st_mode):
                shutil.rmtree(entry)
        except OSError:
            continue


def _remove_control_files(program: Path) -> None:
    # pending remains visible until the replacement has posted and durably
    # marked its final controller result.  Delete it first; a crash between
    # these unlinks leaves state-only recovery, which is unambiguous.
    for name in (PENDING_NAME, UPDATER_STATE_NAME):
        path = program / name
        if not os.path.lexists(path):
            continue
        _plain(path, directory=False)
        path.unlink()
    descriptor = os.open(program, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _rollback(program: Path, data: Path, pending: dict[str, Any], state: dict[str, Any], error: str) -> None:
    previous = state.get("previous_version")
    if not isinstance(previous, str) or VERSION_RE.fullmatch(previous) is None:
        raise UpdateFailure(f"rollback has no valid previous version: {error}")
    if "rollback_probe" in state:
        _check_binding(program, data, state)
    _trace(_result_path(data, pending["activation_id"]).parent, "rollback", phase=state.get("phase"))
    previous_binary = program / "versions" / previous / "RigPilotAgent"
    _plain(previous_binary, directory=False)
    target = program / "versions" / pending["version"]
    incoming = program / "versions" / f".incoming-{pending['version']}-{pending['activation_id']}"
    quarantine = program / "versions" / f".rolled-back-{pending['version']}-{pending['activation_id']}"
    owns_slot = state.get("slot_created") is True or state.get("phase") == "slot_installing"
    if owns_slot and pending["version"] != previous and os.path.lexists(target) and not quarantine.exists():
        try:
            _plain(target, directory=True)
            if target.parent != program / "versions":
                raise UpdateFailure("rollback target slot escapes the versions directory")
            target.rename(quarantine)
            _fsync_directory(target.parent)
        except (OSError, UpdateFailure) as exc:
            error = f"{error}; failed to quarantine target slot: {exc}"
    if incoming.is_dir() and not incoming.is_symlink():
        shutil.rmtree(incoming)
    # Cleanup is mandatory and precedes every
    # remaining durable write.  The previous order wrote the receipt first,
    # so ENOSPC failed the whole rollback and wedged the ~2x-package staged
    # payload while the recovery timer retried the same failing write
    # forever.  Deleting payload files and renaming slots consumes no free
    # space; performing them first guarantees the pointer write, the receipt,
    # and the previous-version restart can complete on a full filesystem.
    # Every step is idempotent, so a crash mid-rollback stays retryable.
    _cleanup_staged_payload(data, pending)
    _write_active(program, previous)
    if "rollback_probe" in state:
        # Publish once, before service startup. The old Agent may report this
        # receipt immediately. Never turn a timer retry into a second result.
        _write_result(data, pending, "rolled_back", error)
        _write_state(program, state, "restoring")
        _restore_service(program, data, state)
        return
    restart_error: Exception | None = None
    try:
        # An aborted handoff or a retried receipt may find the original
        # process still serving. Only its exact installed executable counts.
        if not _service_runs_target(program, previous):
            _run_systemctl("restart", "rigpilot-agent.service")
        _run_systemctl("is-active", "--quiet", "rigpilot-agent.service")
    except (OSError, subprocess.SubprocessError) as exc:
        restart_error = exc
        error = f"{error}; rollback restart failed: {exc}"
    # The old Agent consumes this receipt to resume the miner stopped before
    # staging.  Recovery state is erased only once the receipt is durable; a
    # receipt failure after cleanup still raises so the timer retries the
    # remaining writes (cleanup above is a no-op on retry).
    _write_result(data, pending, "rolled_back", error)
    if restart_error is not None:
        raise UpdateFailure(error) from restart_error
    _remove_control_files(program)


def _validate_pending(pending: Any) -> dict[str, Any]:
    required = {
        "schema_version", "version", "relative_executable", "activation_id",
        "command_id", "agent_id",
    }
    if not isinstance(pending, dict) or set(pending) != required:
        raise UpdateFailure("pending update metadata fields are invalid")
    if (
        pending.get("schema_version") != SCHEMA_VERSION
        or not isinstance(pending.get("version"), str)
        or VERSION_RE.fullmatch(pending["version"]) is None
        or pending.get("relative_executable") != f"versions/{pending['version']}/RigPilotAgent"
        or not isinstance(pending.get("activation_id"), str)
        or ACTIVATION_RE.fullmatch(pending["activation_id"]) is None
        or not isinstance(pending.get("command_id"), str)
        or UUID_RE.fullmatch(pending["command_id"]) is None
        or not isinstance(pending.get("agent_id"), str)
        or UUID_RE.fullmatch(pending["agent_id"]) is None
    ):
        raise UpdateFailure("pending update metadata is invalid")
    return pending


def _read_optional_json(path: Path) -> dict[str, Any] | None:
    if not os.path.lexists(path):
        return None
    try:
        info = _plain(path, directory=False)
        if info.st_size > 32_768:
            raise UpdateFailure("update recovery metadata is too large")
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise UpdateFailure("update recovery metadata is invalid") from exc
    if not isinstance(value, dict):
        raise UpdateFailure("update recovery metadata is invalid")
    return value


def _read_control(program: Path) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    pending_value = _read_optional_json(program / PENDING_NAME)
    state = _read_optional_json(program / UPDATER_STATE_NAME)
    pending = _validate_pending(pending_value) if pending_value is not None else None
    if state is not None:
        if state.get("schema_version") != SCHEMA_VERSION:
            raise UpdateFailure("updater recovery metadata is invalid")
        state_pending = _validate_pending(state.get("pending"))
        if pending is not None and state_pending != pending:
            raise UpdateFailure("pending and recovery metadata do not match")
        pending = state_pending
    return pending, state


def _write_state(program: Path, state: dict[str, Any], phase: str) -> None:
    updated = dict(state)
    updated["phase"] = phase
    _atomic_json(program / UPDATER_STATE_NAME, updated)
    state.clear()
    state.update(updated)


def _process_start(pid: int) -> str | None:
    """Read stat field 22. The comm field can contain spaces, ')' and non-ASCII bytes."""
    try:
        raw = Path(f"/proc/{pid}/stat").read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return None
    except OSError as exc:
        raise UpdateFailure("cannot read Agent process birth time") from exc
    fields = raw.rpartition(b") ")[2].split()
    if not raw.startswith(f"{pid} (".encode()) or len(fields) < 20 or not fields[19].isdigit():
        raise UpdateFailure("invalid Agent process status")
    return None if fields[0] in (b"Z", b"X") else fields[19].decode("ascii")


def _same_instance(pid: int, start: str, expected: Path) -> bool:
    if _process_start(pid) != start:
        return False
    exe = Path(f"/proc/{pid}/exe")
    try:
        matched = os.readlink(exe) == str(expected) and exe.samefile(expected)
    except OSError as exc:
        if _process_start(pid) != start:
            return False
        raise UpdateFailure("cannot verify the Agent process executable") from exc
    if _process_start(pid) != start:
        return False
    if not matched:
        raise UpdateFailure("Agent PID executable does not match its installed slot")
    return True


def _main_pid() -> int:
    completed = _run_systemctl("show", "--property=MainPID", "--value", SERVICE, check=False)
    pid = (completed.stdout or "").strip()
    if completed.returncode or not pid.isascii() or not pid.isdigit() or int(pid) == 1:
        raise UpdateFailure("cannot establish the Agent service MainPID")
    return int(pid)


def _service_runs_target(program: Path, version: str) -> bool:
    try:
        pid = _main_pid()
        start = _process_start(pid) if pid else None
        return bool(start and _same_instance(pid, start, program / "versions" / version / "RigPilotAgent"))
    except (OSError, ValueError, subprocess.SubprocessError, UpdateFailure):
        return False


def _unit_status() -> tuple[str, str, int]:
    """One manager snapshot. Never stop a unit that can signal its miners."""
    result = _run_systemctl(
        "show", "--property=MainPID", "--property=ActiveState",
        "--property=SubState", "--property=KillMode", SERVICE, timeout=5,
    )
    props = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    pid = props.get("MainPID", "")
    if (props.get("KillMode") != "process" or not props.get("ActiveState")
            or not props.get("SubState") or not pid.isascii() or not pid.isdigit() or int(pid) == 1):
        raise UpdateFailure("cannot safely establish Agent service state or KillMode")
    return props["ActiveState"], props["SubState"], int(pid)


def _drain_old_unit(job: Path, old_pid: int) -> None:
    # The original Agent has armed the update and voluntarily exited. systemd
    # may still call the unit active (notify + a non-child MAINPID); start
    # would then succeed without launching anything. Settle it BEFORE the
    # pointer swap, never restarting a new or unrecognised live process.
    deadline = time.monotonic() + SERVICE_DRAIN_SECONDS
    stopping = False
    while time.monotonic() < deadline:
        active, sub, pid = _unit_status()
        if not pid and active in {"inactive", "failed"}:
            _trace(job, "service_drained")
            return
        if pid and (pid != old_pid or _process_start(pid) is not None):
            raise UpdateFailure("another live MainPID appeared during Agent service handoff")
        if not stopping and active != "deactivating":
            if _unit_status() != (active, sub, pid) or (pid and _process_start(pid) is not None):
                continue
            _trace(job, "drain_stale_service", pid=pid, substate=sub)
            _run_systemctl("stop", "--no-block", SERVICE, timeout=5)
            stopping = True
        time.sleep(0.5)
    raise UpdateFailure("old Agent service did not settle after voluntary exit")


def _verify_candidate_slot(program: Path, data: Path, state: dict[str, Any]) -> None:
    pending = state["pending"]
    target = program / pending["relative_executable"]
    _check_binding(program, data, state)
    _plain(target.parent, directory=True)
    _plain(target, directory=False)
    if (_read_version(program / ACTIVE_VERSION_NAME) != pending["version"]
            or _sha256(target) != state.get("target_sha256")):
        raise UpdateFailure("replacement Agent slot changed during startup")


def _candidate_started(program: Path, data: Path, state: dict[str, Any]) -> bool:
    """Open the confirmation window only once, even after an updater crash."""
    active, sub, pid = _unit_status()
    if (active, sub) != ("active", "running") or not pid:
        return False
    birth = _process_start(pid)
    if birth is None:
        return False
    pending = state["pending"]
    target = program / pending["relative_executable"]
    if not _same_instance(pid, birth, target):
        return False
    _verify_candidate_slot(program, data, state)
    if _unit_status() != (active, sub, pid) or not _same_instance(pid, birth, target):
        return False
    state.update(target_pid=pid, target_start=birth, recovery_attempts=0,
                 deadline=time.time() + CONFIRMATION_SECONDS)
    _write_state(program, state, "activated")
    _trace(_result_path(data, pending["activation_id"]).parent, "started", pid=pid, start=birth)
    return True


def _start_candidate(program: Path, data: Path, state: dict[str, Any]) -> None:
    deadline = time.monotonic() + SERVICE_START_SECONDS
    _run_systemctl("is-enabled", "--quiet", SERVICE, timeout=5)
    _run_systemctl("start", "--no-block", SERVICE, timeout=5)
    while time.monotonic() < deadline:
        if _candidate_started(program, data, state):
            return
        time.sleep(0.5)
    raise UpdateFailure("replacement Agent service did not establish a verified MainPID before startup timeout")


def _check_identity(data: Path, pending: dict[str, Any]) -> None:
    path = data / "state.json"
    info = _plain(path, directory=False)
    if info.st_mode & 0o077 or info.st_size > 64 * 1024 * 1024:
        raise UpdateFailure("Agent identity file is unsafe")
    try:
        value = json.loads(path.read_bytes())
    except (OSError, ValueError) as exc:
        raise UpdateFailure("Agent identity could not be read") from exc
    if not isinstance(value, dict) or value.get("agent_id") != pending["agent_id"]:
        raise UpdateFailure("Agent identity changed during the update")


def _probe(program: Path, previous: str, nonce: str) -> dict[str, str]:
    slot = program / "versions" / previous
    _plain(slot, directory=True)
    _plain(slot / "RigPilotAgent", directory=False)
    return {
        "id": nonce,
        "version": previous,
        "agent_sha256": _sha256(slot / "RigPilotAgent"),
        "launcher_sha256": _sha256(program / "RigPilotAgentLauncher.sh"),
        "updater_sha256": _sha256(program / "RigPilotAgentUpdater.py"),
    }


def _check_binding(program: Path, data: Path, state: dict[str, Any]) -> None:
    probe = state["rollback_probe"]
    previous = state["previous_version"]
    if (not isinstance(probe, dict) or not isinstance(probe.get("id"), str)
            or not ACTIVATION_RE.fullmatch(probe["id"])
            or probe != _probe(program, previous, probe["id"])):
        raise UpdateFailure("installed rollback components changed")
    _check_identity(data, state["pending"])
    if _read_version(program / ACTIVE_VERSION_NAME) not in {previous, state["pending"]["version"]}:
        raise UpdateFailure("active slot no longer belongs to this update")


def _restore_service(program: Path, data: Path, state: dict[str, Any]) -> None:
    """One bounded timer tick. A living old PID is not proof of a recovered connection."""
    _check_binding(program, data, state)
    previous, pending = state["previous_version"], state["pending"]
    probe = state["rollback_probe"]
    job = _result_path(data, pending["activation_id"]).parent
    old = program / "versions" / previous / "RigPilotAgent"
    if _read_version(program / ACTIVE_VERSION_NAME) != previous:
        raise UpdateFailure("rollback pointer changed")
    request = _read_optional_json(data / PROBE)
    ack = _read_optional_json(data / ACK)
    if request is not None and request != probe:
        raise UpdateFailure("a different local maintenance request is present")
    if ack is not None and ack.get("id") != probe["id"]:
        raise UpdateFailure("a different local maintenance receipt is present")
    if state["phase"] != "restored":
        if request is None:
            _atomic_json(data / PROBE, probe)
        _run_systemctl("is-enabled", "--quiet", SERVICE, timeout=5)
        active, sub, pid = _unit_status()
        birth = _process_start(pid) if pid else None
        if not pid:
            # A delayed old exit can occur minutes after rollback. Only start
            # the existing unit; never spawn a second unmanaged process.
            if active in {"inactive", "failed"}:
                _trace(job, "restore_start")
                _run_systemctl("start", "--no-block", SERVICE, timeout=5)
            elif active == "active" and sub == "exited" and _unit_status() == (active, sub, 0):
                _trace(job, "restore_stale_service", pid=0)
                _run_systemctl("restart", "--no-block", SERVICE, timeout=5)
            return
        if birth is None:
            # The same notify-unit race may prevent restoration after a
            # power loss. Never restart on an unbound PID or on PID reuse.
            if pid in (state.get("old_pid"), state.get("target_pid")):
                active, _, main = _unit_status()
                if active == "active" and main == pid and _process_start(pid) is None:
                    _trace(job, "restore_stale_service", pid=pid)
                    _run_systemctl("restart", "--no-block", SERVICE, timeout=5)
            return
        failed = program / "versions" / f".rolled-back-{pending['version']}-{pending['activation_id']}"
        live = os.readlink(f"/proc/{pid}/exe")
        candidate = failed / "RigPilotAgent"
        target = program / pending["relative_executable"]
        if live == str(target) and state.get("slot_created") is True and "target_sha256" in state:
            # A failed quarantine rename must not strand the candidate while
            # the pointer is already back on the old slot. Require the exact
            # installed bytes as well as a stable MainPID before a restart.
            candidate = target
        if live == str(candidate):
            _plain(candidate.parent, directory=True)
            _plain(candidate, directory=False)
            if "target_sha256" in state and _sha256(candidate) != state["target_sha256"]:
                raise UpdateFailure("rollback candidate slot changed")
            if (_unit_status() == (active, sub, pid)
                    and _same_instance(pid, birth, candidate)):
                _trace(job, "restore_replace_failed_candidate", pid=pid)
                _run_systemctl("restart", "--no-block", SERVICE, timeout=5)
            return
        if not _same_instance(pid, birth, old):
            return
        if (ack is None or type(ack.get("pid")) is not int or type(ack.get("heartbeats")) is not int
                or ack != {**probe, "pid": pid, "heartbeats": 2}
                or _unit_status() != ("active", "running", pid) or not _same_instance(pid, birth, old)):
            _trace(job, "restore_wait_heartbeats", pid=pid, start=birth)
            return
        if (state.get("slot_created") is True and "target_sha256" in state
                and os.path.lexists(target.parent) and not os.path.lexists(failed)):
            _plain(target.parent, directory=True)
            _plain(target, directory=False)
            if _sha256(target) != state["target_sha256"]:
                raise UpdateFailure("rollback candidate slot changed")
            target.parent.rename(failed)
            _fsync_directory(failed.parent)
        _write_state(program, state, "restored")
        _trace(job, "restored", pid=pid)
    for name in (PROBE, ACK):
        (data / name).unlink(missing_ok=True)
    _fsync_directory(data)
    _remove_control_files(program)


def _deadline_open(deadline: Any, durable_anchors: tuple[float, ...]) -> bool:
    """Return True only while the confirmation window can still be open.

    Missing or non-numeric deadlines count as expired, exactly like the
    previous inline comparison.  P4 adds the durable-anchor guard: when the
    current wall clock is provably behind a filesystem timestamp this update
    itself wrote, the wall-clock deadline is unreachable until NTP corrects
    the clock, so treat it as expired and keep recovery bounded.
    """

    if not isinstance(deadline, (int, float)) or isinstance(deadline, bool):
        return False
    now = time.time()
    if now >= deadline:
        return False
    for anchor in durable_anchors:
        if now < anchor - CLOCK_RESET_TOLERANCE_SECONDS:
            return False
    return True


def _durable_mtime_anchors(program: Path) -> tuple[float, ...]:
    """Capture control-file mtimes before recovery rewrites them.

    ``updater-state.json`` is refreshed on every recovery attempt, so an
    anchor captured after that write would inherit a reset clock.  The
    pending pointer is never rewritten during recovery and both files were
    written by the healthy pre-power-loss clock, making their mtimes the
    reliable fallback clock for no-RTC devices.
    """

    anchors: list[float] = []
    for name in (PENDING_NAME, UPDATER_STATE_NAME):
        try:
            info = (program / name).lstat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            anchors.append(info.st_mtime)
    return tuple(anchors)


def _finish_or_rollback(
    program: Path,
    data: Path,
    pending: dict[str, Any],
    state: dict[str, Any],
    durable_anchors: tuple[float, ...] = (),
) -> int:
    def finish() -> int:
        if "target_sha256" in state:
            _verify_candidate_slot(program, data, state)
        _write_result(data, pending, "succeeded")
        if state.get("phase") != "confirmed":
            _write_state(program, state, "confirmed")
        if _reported_valid(data, pending):
            _cleanup_staged_payload(data, pending)
            _remove_control_files(program)
        return 0

    if _confirmation_valid(data, pending) or state.get("phase") == "confirmed":
        return finish()
    attempts = state.get("recovery_attempts", 0)
    if isinstance(attempts, bool) or not isinstance(attempts, int) or attempts < 0:
        raise UpdateFailure("updater recovery attempt counter is invalid")
    attempts += 1
    state["recovery_attempts"] = attempts
    _write_state(program, state, str(state.get("phase", "activated")))
    exhausted = attempts >= MAX_RECOVERY_ATTEMPTS
    if not exhausted and _deadline_open(state.get("deadline"), durable_anchors):
        if "rollback_probe" in state:
            # Recovery is a single bounded timer tick. A crash in "starting"
            # can open the heartbeat window once; later ticks never renew it.
            if state.get("phase") == "starting" and _candidate_started(program, data, state):
                return 0
            active, _, pid = _unit_status()
            if not pid and active in {"inactive", "failed"}:
                if "target_sha256" in state:
                    _verify_candidate_slot(program, data, state)
                _run_systemctl("is-enabled", "--quiet", SERVICE, timeout=5)
                _run_systemctl("start", "--no-block", SERVICE, timeout=5)
        elif not _service_runs_target(program, pending["version"]):
            try:
                _run_systemctl("restart", "rigpilot-agent.service")
            except (OSError, subprocess.SubprocessError):
                return 0
        return 0
    # Receipt may have reached disk while the attempt counter was syncing.
    if _confirmation_valid(data, pending):
        return finish()
    if exhausted:
        reason = "replacement Agent exceeded the bounded recovery attempt limit"
    elif state.get("phase") == "starting":
        reason = "replacement Agent service failed to establish a verified MainPID"
    else:
        reason = "replacement Agent did not confirm two authenticated heartbeats"
    _rollback(program, data, pending, state, reason)
    return 1


def _activation_armed(job: Path, pending: dict[str, Any]) -> bool:
    path = job / "activation-arm.json"
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 32_768:
            raise UpdateFailure("Agent activation arm marker is unsafe")
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return False
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise UpdateFailure("Agent activation arm marker is invalid") from exc
    expected = {
        "schema_version": SCHEMA_VERSION,
        "version": pending["version"],
        "activation_id": pending["activation_id"],
        "command_id": pending["command_id"],
        "agent_id": pending["agent_id"],
        "armed": True,
    }
    if value != expected:
        raise UpdateFailure("Agent activation arm marker does not match this update")
    return True


def _activation_abort_error(job: Path, pending: dict[str, Any]) -> str | None:
    path = job / "activation-abort.json"
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 32_768:
            raise UpdateFailure("Agent activation abort marker is unsafe")
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise UpdateFailure("Agent activation abort marker is invalid") from exc
    if not isinstance(value, dict) or set(value) != {
        "schema_version",
        "version",
        "activation_id",
        "command_id",
        "agent_id",
        "aborted",
        "error",
    }:
        raise UpdateFailure("Agent activation abort marker is invalid")
    error = value.get("error")
    expected = {
        "schema_version": SCHEMA_VERSION,
        "version": pending["version"],
        "activation_id": pending["activation_id"],
        "command_id": pending["command_id"],
        "agent_id": pending["agent_id"],
        "aborted": True,
    }
    if (
        any(value.get(key) != item for key, item in expected.items())
        or not isinstance(error, str)
        or not error.strip()
        or len(error) > 2048
    ):
        raise UpdateFailure("Agent activation abort marker does not match this update")
    return error


def _wait_for_activation(
    job: Path,
    pending: dict[str, Any],
    pid: int,
    expected_start: str | None,
    expected_binary: Path | None = None,
    *,
    timeout: float = AGENT_EXIT_SECONDS,
) -> None:
    started = time.monotonic()
    deadline = started + timeout
    process_exited = expected_start is None
    armed = seen_arm = False
    while time.monotonic() < deadline:
        abort_error = _activation_abort_error(job, pending)
        if abort_error is not None:
            raise UpdateFailure(f"Agent aborted activation: {abort_error}")
        if not process_exited:
            if expected_binary is not None and expected_start is not None:
                process_exited = not _same_instance(pid, expected_start, expected_binary)
            else:
                process_exited = _process_start(pid) != expected_start
            if process_exited:
                _trace(job, "old_instance_exited", pid=pid, elapsed=time.monotonic() - started)
        armed = _activation_armed(job, pending)
        if armed and not seen_arm:
            _trace(job, "armed", elapsed=time.monotonic() - started)
            seen_arm = True
        if process_exited and armed:
            return
        time.sleep(0.2)
    _trace(job, "handoff_timeout", pid=pid, armed=armed, old_exited=process_exited)
    if armed:
        raise UpdateFailure(f"old Agent PID {pid} did not exit within {timeout:g}s after readiness")
    raise UpdateFailure(f"activation was not armed by the Agent within {timeout:g}s")


def activate(args: argparse.Namespace) -> int:
    program, data = _fixed_roots(args.program_root, args.data_root)
    if VERSION_RE.fullmatch(args.version) is None:
        raise UpdateFailure("target version is invalid")
    if ACTIVATION_RE.fullmatch(args.activation_id) is None:
        raise UpdateFailure("activation id is invalid")
    if UUID_RE.fullmatch(args.agent_id) is None or UUID_RE.fullmatch(args.command_id) is None:
        raise UpdateFailure("activation identity is invalid")
    if args.agent_pid <= 1 or args.agent_pid == os.getpid():
        raise UpdateFailure("old Agent PID is invalid")
    job = data / "agent-updates" / "staged" / args.activation_id
    bundle = Path(args.staged_bundle)
    ready = Path(args.ready_path)
    if bundle != job / "bundle" or ready != job / "updater-ready.json":
        raise UpdateFailure("update staging path escapes its activation job")
    _plain(job, directory=True)
    files = verify_bundle(bundle, args.version)
    staged_digest = _sha256(files["RigPilotAgent"])
    # The running Agent already performed the executable --version preflight
    # while /opt was read-only.  Never execute downloaded bytes inside this
    # updater's transient unit: it necessarily has write access to version
    # slots and the fixed v1 trust-anchor directory during the atomic switch.

    previous = _read_version(program / ACTIVE_VERSION_NAME)
    if _version_tuple(args.version) <= _version_tuple(previous):
        raise UpdateFailure("target Agent version must be newer than the active version")
    pending = {
        "schema_version": SCHEMA_VERSION,
        "version": args.version,
        "relative_executable": f"versions/{args.version}/RigPilotAgent",
        "activation_id": args.activation_id,
        "command_id": args.command_id,
        "agent_id": args.agent_id,
    }
    updater_state = {
        "schema_version": SCHEMA_VERSION,
        "pending": pending,
        "previous_version": previous,
        "deadline": time.time() + AGENT_EXIT_SECONDS + CONFIRMATION_SECONDS,
        "phase": "prepared",
        "slot_created": False,
        "recovery_attempts": 0,
    }
    old = program / "versions" / previous / "RigPilotAgent"
    expected_start = _process_start(args.agent_pid)
    if getattr(args, "handoff_start", expected_start) != expected_start:
        raise UpdateFailure("Agent handoff instance changed during verification")
    if expected_start is not None:
        if any(os.path.lexists(job / name) for name in (
            "activation-arm.json", "activation-abort.json", "updater-ready.json",
            "activation-result.json",
        )):
            raise UpdateFailure("this Agent handoff is not a fresh activation")
        _check_identity(data, pending)
        if (_main_pid() != args.agent_pid or not _same_instance(args.agent_pid, expected_start, old)):
            raise UpdateFailure("the Agent handoff is not from the current service instance")
        updater_state.update(old_pid=args.agent_pid, old_start=expected_start)
        if _version_tuple(previous) >= (0, 9, 0):
            updater_state["rollback_probe"] = _probe(program, previous, os.urandom(16).hex())
    _trace(job, "verified", pid=args.agent_pid, start=expected_start)
    # State precedes readiness.  If power is lost after the Agent accepts the
    # ready marker but before pending/active are published, the recovery timer
    # can unambiguously restart the previous version and write a rollback
    # receipt so the stopped miner is resumed.
    _atomic_json(program / UPDATER_STATE_NAME, updater_state)
    confirmed = False
    try:
        _atomic_json(
            ready,
            {
                "schema_version": SCHEMA_VERSION,
                "activation_id": args.activation_id,
                "command_id": args.command_id,
                "agent_id": args.agent_id,
                "updater_pid": os.getpid(),
            },
        )
        _trace(job, "ready")
        _wait_for_activation(job, pending, args.agent_pid, expected_start, old)
        if "rollback_probe" in updater_state:
            _check_binding(program, data, updater_state)
            if _read_version(program / ACTIVE_VERSION_NAME) != previous:
                raise UpdateFailure("the active slot changed before handoff")
        _write_state(program, updater_state, "armed")
        if "rollback_probe" in updater_state:
            _run_systemctl("is-enabled", "--quiet", SERVICE, timeout=5)
            _drain_old_unit(job, args.agent_pid)

        slot = program / "versions" / args.version
        incoming = program / "versions" / f".incoming-{args.version}-{args.activation_id}"
        # Reclaim staging/quarantine leftovers from earlier concluded updates
        # before the existence checks below: an orphaned .incoming-* slot from
        # a hard-crashed activation would otherwise wedge the same version
        # forever, and abandoned .rolled-back-* quarantine slots would keep
        # consuming roughly twice the package size per failed attempt.
        _reclaim_abandoned_slots(program)
        if slot.exists() or incoming.exists():
            raise UpdateFailure("target Agent version slot already exists")
        incoming.mkdir(mode=0o700)
        try:
            shutil.copyfile(files["RigPilotAgent"], incoming / "RigPilotAgent")
            os.chown(incoming / "RigPilotAgent", 0, 0)
            os.chmod(incoming / "RigPilotAgent", 0o755)
            if _sha256(incoming / "RigPilotAgent") != staged_digest:
                raise UpdateFailure("installed Agent slot failed its copy verification")
            with (incoming / "RigPilotAgent").open("rb") as copied_binary:
                os.fsync(copied_binary.fileno())
            os.chmod(incoming, 0o755)
            _fsync_directory(incoming)
            updater_state["slot_created"] = True
            _write_state(program, updater_state, "slot_installing")
            incoming.rename(slot)
            _fsync_directory(program / "versions")
            _write_state(program, updater_state, "slot_ready")
        finally:
            if incoming.exists() and incoming.is_dir() and not incoming.is_symlink():
                shutil.rmtree(incoming)

        if "rollback_probe" in updater_state:
            _check_binding(program, data, updater_state)
            if _read_version(program / ACTIVE_VERSION_NAME) != previous:
                raise UpdateFailure("active Agent slot changed before service startup")
            updater_state.update(target_sha256=staged_digest, deadline=time.time() + SERVICE_START_SECONDS)
            _write_state(program, updater_state, "starting")
        _atomic_json(program / PENDING_NAME, pending)
        _write_active(program, args.version)
        _trace(job, "activated")
        if "rollback_probe" in updater_state:
            _start_candidate(program, data, updater_state)
        else:
            updater_state["deadline"] = time.time() + CONFIRMATION_SECONDS
            _write_state(program, updater_state, "activated")
            _run_systemctl("restart", SERVICE)
            _trace(job, "started")
        deadline = time.monotonic() + CONFIRMATION_SECONDS
        while time.monotonic() < deadline:
            if _confirmation_valid(data, pending):
                if not confirmed:
                    confirmed = True
                    if "target_sha256" in updater_state:
                        _verify_candidate_slot(program, data, updater_state)
                    _trace(job, "confirmed")
                    _write_result(data, pending, "succeeded")
                    _write_state(program, updater_state, "confirmed")
                if _reported_valid(data, pending):
                    _cleanup_staged_payload(data, pending)
                    _remove_control_files(program)
                    return 0
            time.sleep(1)
        if not confirmed and _confirmation_valid(data, pending):
            # A confirmation durably written
            # during the final sleep window was previously never rechecked,
            # so a healthy replacement could be rolled back off-by-one.
            # Re-examine once after the loop deadline before rolling back.
            confirmed = True
            if "target_sha256" in updater_state:
                _verify_candidate_slot(program, data, updater_state)
            _trace(job, "confirmed_at_deadline")
            _write_result(data, pending, "succeeded")
            _write_state(program, updater_state, "confirmed")
            if _reported_valid(data, pending):
                _cleanup_staged_payload(data, pending)
                _remove_control_files(program)
                return 0
        if confirmed:
            # Never roll back a replacement that already proved two
            # authenticated heartbeats.  The recovery timer retains pending
            # until mark_activation_reported publishes its exact receipt.
            return 0
        raise UpdateFailure("replacement Agent did not confirm two authenticated heartbeats before the rollback deadline")
    except Exception as exc:
        if confirmed:
            # Receipt/cleanup failures remain retryable by recovery.  A
            # replacement that proved its health must not be rolled back
            # merely because final bookkeeping could not be persisted.
            raise UpdateFailure(f"confirmed update finalization failed: {exc}") from exc
        # A manager error or slow status read can race a successful durable
        # confirmation. Preserve it even when the 'started' write failed.
        if (updater_state.get("phase") in {"starting", "activated"}
                and _read_version(program / ACTIVE_VERSION_NAME) == pending["version"]
                and _confirmation_valid(data, pending)):
            return _finish_or_rollback(program, data, pending, updater_state)
        _rollback(program, data, pending, updater_state, str(exc))
        return 1


def recover(args: argparse.Namespace) -> int:
    program, data = _fixed_roots(args.program_root, args.data_root)
    if not os.path.lexists(program / PENDING_NAME) and not os.path.lexists(program / UPDATER_STATE_NAME):
        return 0
    pending, state = _read_control(program)
    if pending is None:
        # Both files absent was handled above; reaching this branch means a
        # malformed partial cleanup and must not be silently ignored.
        raise UpdateFailure("update recovery metadata has no bound activation")
    # P4: capture the durable control-file mtimes before any recovery write
    # refreshes them, so a reset clock cannot launder its own timestamps.
    durable_anchors = _durable_mtime_anchors(program)
    active = _read_version(program / ACTIVE_VERSION_NAME)
    if state is None:
        # The normal cleanup order removes pending before state.  Therefore a
        # pending-only record can only be a partial legacy/manual mutation.
        # If controller reporting is complete it is safe to finish cleanup;
        # otherwise synthesize a bounded state so recovery reaches a terminal
        # receipt instead of remaining wedged forever.
        if _reported_valid(data, pending):
            _write_result(data, pending, "succeeded")
            _cleanup_staged_payload(data, pending)
            _remove_control_files(program)
            return 0
        state = {
            "schema_version": SCHEMA_VERSION,
            "pending": pending,
            "previous_version": active,
            "deadline": time.time(),
            "phase": "confirmed" if _confirmation_valid(data, pending) else "activated",
            "slot_created": False,
            "recovery_attempts": 0,
        }
        _atomic_json(program / UPDATER_STATE_NAME, state)
    previous = state.get("previous_version")
    if not isinstance(previous, str) or VERSION_RE.fullmatch(previous) is None:
        raise UpdateFailure("update recovery has no valid previous version")
    if "rollback_probe" in state:
        _plain(_result_path(data, pending["activation_id"]).parent, directory=True)
        if state.get("phase") in {"restoring", "restored"}:
            _restore_service(program, data, state)
            return 0
        _check_binding(program, data, state)
        failed = program / "versions" / f".rolled-back-{pending['version']}-{pending['activation_id']}"
        if state.get("slot_created") and os.path.lexists(failed):
            _rollback(program, data, pending, state, "online rollback was interrupted")
            return 1
    if active == previous and state.get("phase") in {"prepared", "slot_ready"}:
        _rollback(
            program,
            data,
            pending,
            state,
            "online update was interrupted before activation",
        )
        return 1
    if active == pending["version"]:
        if not os.path.lexists(program / PENDING_NAME):
            _atomic_json(program / PENDING_NAME, pending)
        return _finish_or_rollback(program, data, pending, state, durable_anchors)
    _rollback(
        program,
        data,
        pending,
        state,
        "online update active-version pointer was inconsistent after restart",
    )
    return 1


def parser() -> argparse.ArgumentParser:
    value = argparse.ArgumentParser(description="RigPilot fixed Linux Agent updater")
    commands = value.add_subparsers(dest="action", required=True)
    activate_parser = commands.add_parser("activate")
    recover_parser = commands.add_parser("recover")
    for command in (activate_parser, recover_parser):
        command.add_argument("--program-root", required=True)
        command.add_argument("--data-root", required=True)
    activate_parser.add_argument("--staged-bundle", required=True)
    activate_parser.add_argument("--version", required=True)
    activate_parser.add_argument("--activation-id", required=True)
    activate_parser.add_argument("--agent-id", required=True)
    activate_parser.add_argument("--command-id", required=True)
    activate_parser.add_argument("--agent-pid", required=True, type=int)
    activate_parser.add_argument("--ready-path", required=True)
    return value


def main() -> int:
    args = parser().parse_args()
    UPDATE_LOCK.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    flags = os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(UPDATE_LOCK, flags, 0o600), "r+b") as lock:
        info = os.fstat(lock.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
                or info.st_mode & 0o022):
            raise UpdateFailure("the system update lock is unsafe")
        deadline = time.monotonic() + UPDATE_LOCK_WAIT_SECONDS
        while True:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if args.action == "recover":
                    return 0
                if time.monotonic() >= deadline:
                    print(
                        "RigPilot Agent update failed: another install, update, or "
                        "recovery process still owns the update lock",
                        file=sys.stderr,
                        flush=True,
                    )
                    return 75
                time.sleep(0.2)
        try:
            if args.action == "recover":
                return recover(args)
            program, data = _fixed_roots(args.program_root, args.data_root)
            if any(os.path.lexists(p) for p in (
                program / PENDING_NAME, program / UPDATER_STATE_NAME,
                program / ".bootstrap-maintenance", data / PROBE, data / ACK,
            )):
                raise UpdateFailure("a previous update or local maintenance transaction is unresolved")
            args.handoff_start = _process_start(args.agent_pid)
            if args.agent_pid <= 1 or args.handoff_start is None:
                raise UpdateFailure("the Agent handoff process is missing")
            return activate(args)
        except (UpdateFailure, OSError, subprocess.SubprocessError) as exc:
            print(f"RigPilot Agent update failed: {exc}", file=sys.stderr)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
