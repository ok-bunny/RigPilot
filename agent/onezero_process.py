"""Identify an imported OneZeroMiner supervisor and at most one native worker."""
from __future__ import annotations

import os
from pathlib import Path

import psutil

from .imported_runtime import _image_digest, _regular
from .miner_packages import _verified_file_identity
from .process_identity import managed_argv_fingerprint


def is_onezero(record):
    return (record.get("version") == 8 and record.get("miner_type") == "imported"
            and Path(record["executable"]).name == ("onezerominer.exe" if os.name == "nt" else "onezerominer"))


def _check(value):
    if not value:
        raise ValueError("unverified OneZeroMiner process identity")


def _principal(p):
    if os.name == "nt":
        return p.username()
    return p.uids(), os.getsid(p.pid), os.getpgid(p.pid)


class Invocation:
    """Keep the managed PID as the parent. A matching name never grants ownership."""

    def __init__(self, parent, record):
        _check(is_onezero(record))
        self.parent = parent
        self.record = record
        self.image = Path(record["executable"])
        _check(self.image.is_absolute() and self.image.resolve(strict=True) == self.image)
        self.identity = _verified_file_identity(_regular(self.image))
        _check(_image_digest(self.image, self.identity, "windows" if os.name == "nt" else "linux")
               == record["program_sha256"])
        self.principal = _principal(parent)
        self.worker = None
        self._parent()
        peers = self._children()
        _check(len(peers) <= 1)
        if peers:
            self.worker, = peers
            self.birth = self.worker.create_time()
            _check(self.birth >= record["create_time"] and self.worker.pid != parent.pid)
        self.verify()

    def _member(self, p, created):
        _check(p.is_running() and p.create_time() == created and Path(p.exe()) == self.image
               and _principal(p) == self.principal
               and _verified_file_identity(_regular(self.image)) == self.identity)
        if os.name != "nt":
            _check(self.image.samefile(f"/proc/{p.pid}/exe"))
        argv = p.cmdline()
        _check(managed_argv_fingerprint(argv, executable=self.image) == self.record["argv_sha256"])
        for flag, value in (("--api-host", "127.0.0.1"), ("--api-port", str(self.record["api_port"]))):
            _check(argv.count(flag) == 1 and argv[argv.index(flag):][:2] == [flag, value])

    def _parent(self):
        _check(self.parent.pid == self.record["pid"])
        self._member(self.parent, self.record["create_time"])

    def _children(self):
        return [p for p in self.parent.children(recursive=False) if Path(p.exe()) == self.image]

    def verify(self):
        self._parent()
        if self.worker is not None:
            self._member(self.worker, self.birth)
            _check(self.worker.ppid() == self.parent.pid)
        _check(self._children() == ([] if self.worker is None else [self.worker]))

    def finish_worker(self):
        """After the parent exits only the already proved worker can be signalled."""
        p = self.worker
        if p is None:
            return
        try:
            if not p.is_running() or p.status() == psutil.STATUS_ZOMBIE:
                return
            self._member(p, self.birth)
            p.terminate()
            try:
                p.wait(timeout=4)
            except psutil.TimeoutExpired:
                self._member(p, self.birth)
                p.kill()
                p.wait(timeout=3)
        except psutil.NoSuchProcess:
            return

