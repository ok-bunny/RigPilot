"""Offline factory machine identity contracts for the public build."""
from pathlib import Path
import importlib.util

import pytest

APPLIANCE_DIR = Path(__file__).resolve().parents[1]


def load_gate_tool(name):
    path = APPLIANCE_DIR / name
    spec = importlib.util.spec_from_file_location("identity_gate_test_tool", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_factory_machine_id_readable_after_hardened_build_umask(tmp_path, monkeypatch):
    import os
    import stat

    policy = load_gate_tool("apply-final-image-policy.py")
    target = tmp_path / "etc/machine-id"
    target.parent.mkdir()
    target.write_bytes(b"")
    target.chmod(0o600)
    requested_owners = []
    monkeypatch.setattr(policy.os, "chown", lambda path, uid, gid: requested_owners.append((uid, gid)))
    old_mask = os.umask(0o077)
    try:
        policy.prepare_factory_machine_id(tmp_path)
    finally:
        os.umask(old_mask)
    assert requested_owners == [(0, 0)]
    assert target.read_bytes() == b""
    assert stat.S_IMODE(target.stat().st_mode) == 0o444


@pytest.mark.parametrize("invalid", ["identity", "symlink", "hardlink"])
def test_factory_machine_id_rejects_existing_identity_and_links(tmp_path, invalid):
    import os

    policy = load_gate_tool("apply-final-image-policy.py")
    target = tmp_path / "etc/machine-id"
    target.parent.mkdir()
    other = tmp_path / "other"
    other.touch()
    if invalid == "identity":
        target.write_text("0123456789abcdef0123456789abcdef\n")
    elif invalid == "symlink":
        target.symlink_to(other)
    else:
        os.link(other, target)
    with pytest.raises(RuntimeError, match="machine-id"):
        policy.prepare_factory_machine_id(tmp_path)
    if invalid == "identity":
        assert target.read_text() == "0123456789abcdef0123456789abcdef\n"
