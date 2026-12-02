"""Offline recovery for oversized compact state files written by older Agents."""

from __future__ import annotations

import json
import os
import stat
import tempfile
from pathlib import Path
from typing import BinaryIO

from . import state

_MAX_LEGACY_BYTES = 2 * 1024**3
_MAX_ENTRY_BYTES = 256 * 1024
_MAX_ENTRIES = 10_000
_DECODER = json.JSONDecoder()


def _entry(handle: BinaryIO) -> tuple[str, str, int, bytes]:
    """Decode one compact key/value pair and consume its following delimiter."""
    start = handle.tell()
    size = 16 * 1024
    while size <= _MAX_ENTRY_BYTES:
        handle.seek(start)
        block = handle.read(size)
        text = block.decode("ascii")
        try:
            key, colon = _DECODER.raw_decode(text)
            if text[colon] != ":":
                raise ValueError
            value, end = _DECODER.raw_decode(text, colon + 1)
            delimiter = text[end]
        except (IndexError, ValueError):
            if len(block) == size:
                size *= 2
                continue
            break
        if not isinstance(key, str) or not 0 < len(key) <= 256 or not isinstance(value, dict):
            break
        completed = value.get("completed_at", "")
        if not isinstance(completed, str) or len(completed) > 128 or delimiter not in ",}":
            break
        handle.seek(start + end + 1)
        return key, completed, end, delimiter.encode("ascii")
    raise state.StateError("invalid or oversized legacy command history entry")


def _identity(info: os.stat_result) -> tuple[int, ...]:
    if (not stat.S_ISREG(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400
            or not state._MAX_STATE_FILE_BYTES < info.st_size <= _MAX_LEGACY_BYTES
            or (os.name != "nt" and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600))):
        raise state.StateError("recovery requires a private, oversized legacy state file")
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_mode)


def recover_state_history(source: Path, history_limit: int) -> int:
    """Verify old serialized records and publish a new, private sibling exclusively."""
    target = source.with_name(source.name + ".recovered")
    marker = b',"command_history":{'
    try:
        original = _identity(source.lstat())
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
        with os.fdopen(os.open(source, flags), "rb") as handle:
            if _identity(os.fstat(handle.fileno())) != original:
                raise state.StateError("legacy state changed before recovery")
            # Older save_state used ensure_ascii=True, compact JSON, sorted keys.
            # Read the identity only from that known envelope.
            head = handle.read(16 * 1024)
            split = head.index(marker)
            identity = json.loads(head[:split] + b"}")
            if set(identity) != {"agent_id", "agent_secret"}:
                raise ValueError
            prefix = head[:split + len(marker)]
            handle.seek(len(prefix))
            records = []
            keys = set()
            while len(records) < _MAX_ENTRIES:
                offset = handle.tell()
                key, completed, length, delimiter = _entry(handle)
                if key in keys:
                    raise ValueError
                keys.add(key)
                records.append((completed, offset, length))
                if delimiter == b"}":
                    break
            else:
                raise state.StateError("legacy command history exceeds its configured entry limit")
            suffix = handle.read(state._MAX_STATE_FILE_BYTES + 1)
            if len(suffix) > state._MAX_STATE_FILE_BYTES or not suffix.startswith(b","):
                raise ValueError
            metadata = json.loads(b"{" + suffix[1:])
            if set(metadata) != {"enrolled_at", "heartbeat_interval", "workload_counter_state"}:
                raise ValueError
            remaining = state._MAX_STATE_FILE_BYTES - len(prefix) - 1 - len(suffix)
            selected: list[tuple[int, int]] = []
            for _, offset, length in sorted(records, reverse=True)[:history_limit]:
                cost = length + bool(selected)
                if cost > remaining:
                    break
                remaining -= cost
                selected.append((offset, length))
            if not selected:
                raise state.StateError("legacy non-history state and latest command exceed the byte limit")

            # Verify with the normal reader before the new path becomes visible.
            with tempfile.TemporaryDirectory(dir=source.parent, prefix=".state-recovery-") as directory:
                temporary = Path(directory) / "state.json"
                with temporary.open("xb") as output:
                    if os.name != "nt":
                        os.fchmod(output.fileno(), 0o600)
                    output.write(prefix)
                    for i, (offset, length) in enumerate(reversed(selected)):
                        handle.seek(offset)
                        if i:
                            output.write(b",")
                        output.write(handle.read(length))
                    output.write(b"}" + suffix)
                    output.flush()
                    os.fsync(output.fileno())
                restored = state.load_state(temporary)
                if restored is None or len(restored.command_history) != len(selected):
                    raise state.StateError("recovered state failed verification")
                if _identity(os.fstat(handle.fileno())) != original or _identity(source.lstat()) != original:
                    raise state.StateError("legacy state changed during recovery")
                os.link(temporary, target)
                state._fsync_directory(source.parent)
            return len(selected)
    except FileExistsError:
        raise state.StateError("the recovered state already exists; existing files were preserved") from None
    except (OSError, ValueError, TypeError, RecursionError):
        raise state.StateError("legacy state could not be recovered from its compact on-disk format") from None
