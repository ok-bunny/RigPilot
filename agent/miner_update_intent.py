"""Serialize update recovery with newer operator mining decisions."""

from __future__ import annotations

import os
import re
import stat
import time
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path

from .config import AgentConfig
from .fsutil import fsync_directory

_ACTIVE = ContextVar[Path | None]("mining_intent_data_root", default=None)


class MiningIntentError(RuntimeError):
    """The local mining decision could not be serialized or published."""


def _cancel_resume_markers(data: Path) -> None:
    updates = data / "agent-updates"
    directory = updates / "miner-resume"
    for path in (data, updates, directory):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise MiningIntentError("managed miner resume directory is unsafe")
    removed = False
    for entry in directory.iterdir():
        if re.fullmatch(r"[0-9a-f]{32}\.(?:json|flight)", entry.name):
            # Clear the startup authorization before its supplemental binding.
            # unlink removes the precise directory entry, never a link target.
            marker = entry.with_suffix(".json")
            marker.unlink(missing_ok=True)
            marker.with_suffix(".flight").unlink(missing_ok=True)
            removed = True
    if removed and os.name != "nt":
        fsync_directory(directory, strict=True)


@contextmanager
def mining_file_lock(data: Path, *, name: str = ".miner-update-intent.lock"):
    """Hold one fixed local coordination file across processes."""
    data.mkdir(parents=True, exist_ok=True)
    directory = data.lstat()
    if not stat.S_ISDIR(directory.st_mode) or getattr(directory, "st_file_attributes", 0) & 0x400:
        raise MiningIntentError("managed miner coordination directory is unsafe")
    lock = data / name
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    fd = os.open(lock, flags, 0o600)
    try:
        info = os.fstat(fd)
        entry = lock.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or not os.path.samestat(info, entry) or getattr(entry, "st_file_attributes", 0) & 0x400):
            raise MiningIntentError("managed miner intent lock is unsafe")
        until = time.monotonic() + 30
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except (PermissionError, BlockingIOError) as exc:
                if time.monotonic() >= until:
                    raise MiningIntentError("another managed miner transition is still running") from exc
                time.sleep(0.05)
        yield
    finally:
        # Closing the sole descriptor releases this process's advisory lock.
        os.close(fd)


@contextmanager
def mining_intent(config: AgentConfig, *, explicit: bool):
    data = config.state_file.parent.absolute()
    if _ACTIVE.get() == data or (
        explicit and not config.allow_agent_updates and not os.path.lexists(data / "agent-updates")
    ):
        yield
        return
    # The delayed secondary holds the package cache lock during preparation.
    # Its work never acquires this intent lock, so explicit stop can cancel it.
    with mining_file_lock(data):
        if explicit:
            _cancel_resume_markers(data)
        token = _ACTIVE.set(data)
        try:
            yield
        finally:
            _ACTIVE.reset(token)


def explicit_mining_intent(method):
    @wraps(method)
    def wrapped(manager, *args, **kwargs):
        with mining_intent(manager.config, explicit=True):
            return method(manager, *args, **kwargs)
    return wrapped


def update_mining_intent(function):
    @wraps(function)
    def wrapped(config, *args, **kwargs):
        try:
            with mining_intent(config, explicit=False):
                return function(config, *args, **kwargs)
        except (OSError, MiningIntentError) as exc:
            from .agent_updates import AgentUpdateError
            raise AgentUpdateError("managed miner update intent could not be persisted or verified") from exc
    return wrapped


def recovered_mining_intent(method):
    @wraps(method)
    def wrapped(manager, *args, **kwargs):
        try:
            with mining_intent(manager.config, explicit=False):
                return method(manager, *args, **kwargs)
        except (OSError, MiningIntentError) as exc:
            from .managed_miners import ManagedMinerError
            raise ManagedMinerError("managed miner recovery intent could not be verified") from exc
    return wrapped
