"""Local, process-bound acknowledgement of a privileged bootstrap transaction."""
from __future__ import annotations

import json
import os
import platform
import re
import stat
import sys
from pathlib import Path

from .agent_updates import (
    AgentUpdateError, _agent_update_bootstrap_metadata, _atomic_json,
    _linux_update_layout, _portable_root, _sha256_file, _windows_program_data,
)
from .config import AgentConfig
from .fsutil import is_link_or_reparse
from .state import AgentState
from .version import __version__


def _request(path: Path) -> dict[str, str] | None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(info.st_mode) or is_link_or_reparse(info)
            or info.st_size > 4096 or info.st_nlink != 1):
        raise AgentUpdateError("unsafe bootstrap request")
    obj = json.loads(path.read_text(encoding="utf-8"))
    digests = {"agent_sha256", "launcher_sha256", "updater_sha256"}
    if (not isinstance(obj, dict) or set(obj) != digests | {"id", "version"}
            or not all(isinstance(v, str) for v in obj.values())
            or not re.fullmatch("[0-9a-f]{32}", obj["id"])
            or obj["version"] != __version__
            or not all(re.fullmatch("[0-9a-f]{64}", obj[k]) for k in digests)):
        raise AgentUpdateError("invalid bootstrap request")
    return obj


class BootstrapHealth:
    """Count only successful, authenticated calls from this long-lived process.

    No counters are read back from disk. A new transaction, restored executable
    or changed device must obtain two fresh responses from the controller.
    """

    def __init__(self) -> None:
        self._identity: tuple[str, int] | None = None
        self._pending: dict[str, str] | None = None
        self._confirmed = False
        self._count = 0
        self.waiting = False

    def note(self, config: AgentConfig, state: AgentState) -> None:
        if not getattr(sys, "frozen", False):
            return
        windows = platform.system() == "Windows"
        data = config.state_file.parent
        if windows:
            if data != _windows_program_data() / "RigPilotAgentPortable" / "data":
                return
        elif data != Path("/var/lib/rigpilot-agent"):
            return
        self._record(config, state.agent_id, data, windows)

    def _record(self, config: AgentConfig, agent_id: str, data: Path, windows: bool) -> None:
        key = (agent_id, os.getpid())
        if key != self._identity:
            self._identity = key
            self._pending = None
            self._count = 0
            self._confirmed = False
        self._count = min(2, self._count + 1)
        path = data / "bootstrap-maintenance.json"
        self.waiting = False
        try:
            request = _request(path)
        except (OSError, ValueError, AgentUpdateError):
            self._pending = None
            self._confirmed = False
            raise
        if windows and self._count == 2:
            # Recovery requires a *fresh* old-slot heartbeat from the observed
            # process. A persistent PID or the mere launch of PowerShell is not proof.
            if not data.is_dir() or is_link_or_reparse(data.lstat()):
                raise AgentUpdateError("unsafe bootstrap health directory")
            _atomic_json(data / "bootstrap-health.json", {
                "agent_id": agent_id, "version": __version__, "pid": key[1],
                "heartbeats": 2,
            }, durable_file=False)
        if request != self._pending:
            self._pending = request
            self._confirmed = False
            self.waiting = request is not None
            return
        if request is None or self._confirmed:
            return
        self.waiting = True
        if windows:
            root, program = _portable_root(config)
        else:
            root, trusted_data, program = _linux_update_layout(config)
            if data != trusted_data:
                raise AgentUpdateError("bootstrap data root changed")
        boot = _agent_update_bootstrap_metadata(
            system_name="Windows" if windows else "Linux", root=root,
        )
        if (boot["protocol"] != "agent_bootstrap.v2"
                or request["launcher_sha256"] != boot["launcher"]["sha256"]
                or request["updater_sha256"] != boot["updater"]["sha256"]
                or request["agent_sha256"] != _sha256_file(program)
                or request != _request(path)):
            raise AgentUpdateError("running components do not match bootstrap request")
        _atomic_json(data / "bootstrap-confirmed.json",
                     {**request, "heartbeats": 2, "pid": key[1]},
                     durable_directory=not windows)
        self._confirmed = True
        self.waiting = False
