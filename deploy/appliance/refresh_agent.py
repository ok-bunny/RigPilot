"""Refresh only the factory seed on a disposable mounted image.

The caller authenticates the base, checks both full packages with the release
reader, and owns the NBD mount. Never accept a live installation as the root.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import tarfile
import tempfile
from pathlib import Path

SEED = "usr/lib/rigpilot-bootstrap/package"
MUTABLE = frozenset({"RigPilotAgent", "agent-release.json", "SHA256SUMS", "VERSION", "README-Ubuntu.txt"})
FIXED = frozenset({"Install.sh", "Remove-Systemd.sh", "Start-Portable.sh", "RigPilotAgentLauncher.sh",
                   "RigPilotAgentUpdater.py", "rigpilot-agent.service", "rigpilot-agent-supervision.conf",
                   "rigpilot-agent-update-recovery.service", "rigpilot-agent-update-recovery.timer"})
SYSTEM = ("target", "nvidia", "retained_dkms", "rootfs_recipe", "factory_memory_policy")


class FullBuildRequired(ValueError):
    """The inputs require the full image workflow."""


def require(ok, tag):
    if not ok:
        raise FullBuildRequired(tag)


def version(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value),
            "invalid version")
    return tuple(map(int, value.split(".")))


def changes(old, new):
    """Both file maps come from independently verified Linux Full archives."""
    require(set(old) == set(new) and (FIXED | MUTABLE) <= set(old), "seed layout changed")
    for name in old:
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", name), "unsafe seed name")
        for value in (old[name], new[name]):
            require(re.fullmatch(r"[0-9a-f]{64}", value), "invalid member digest")
    delta = {n for n in old if new[n] != old[n]}
    require(delta <= MUTABLE, "installer, Bootstrap or fixed file changed")
    require(MUTABLE - {"README-Ubuntu.txt"} <= delta, "incomplete version transition")
    return sorted(delta)


def plan(base, profile, previous_profile, old, new, overlays, guide):
    """Pin the previous seal, the system recipe and the two qualified packages."""
    ref = profile["future_build_base"]
    require(base["status"] == "offline_verified_ready_for_boot" and
            base["raw_sha256"] == ref["raw_sha256"] and
            base["compressed_sha256"] == ref["sha256"] and
            base["raw_bytes"] == ref["virtual_bytes"], "wrong factory image")
    require(base["agent"] == old and new["archive_sha256"] == profile["agent"]["next_full_archive_sha256"],
            "wrong seed")
    require(all(profile[k] == previous_profile[k] for k in SYSTEM), "system recipe changed")
    require(overlays == base["overlay_sha256"] and guide == base["registration_guide_sha256"],
            "overlay or provisioning changed")
    require(version(profile["next_release"]) > version(base["image_release"]) and
            version(profile["agent"]["next_full_version"]) > version(base["agent_version"]), "not a forward update")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", profile["next_build_revision"]),
            "unsafe build revision")
    return changes(old["file_hashes"], new["file_hashes"])


def check_layer(info, expected_base, size):
    """A backing file is allowed only for the private scratch layer, never the final disk."""
    require(info.get("format") == "qcow2" and info.get("virtual-size") == size and
            info.get("backing-filename-format") == "raw" and
            info.get("backing-filename") == str(expected_base) and
            info.get("full-backing-filename", str(expected_base)) == str(expected_base) and
            not info.get("backing-filename-hidden") and not info.get("encrypted") and
            not info.get("format-specific", {}).get("data", {}).get("data-file"), "wrong backing store")


def metadata(release, policy, base, profile):
    lines = release.splitlines()
    fields = dict(line.split("=", 1) for line in lines)
    require(len(fields) == len(lines) and fields["NAME"] == "RigPilotOS" and
            fields["VERSION"] == base["image_release"] and
            fields["AGENT_SEED_VERSION"] == policy["agent_version"] == base["agent_version"] and
            fields["BUILD_REVISION"] == policy["build_revision"] == base["build_revision"],
            "factory metadata mismatch")
    fields.update(VERSION=profile["next_release"], BUILD_REVISION=profile["next_build_revision"],
                  AGENT_SEED_VERSION=profile["agent"]["next_full_version"])
    policy = dict(policy, agent_version=fields["AGENT_SEED_VERSION"], build_revision=fields["BUILD_REVISION"])
    return ("".join(f"{k}={v}\n" for k, v in fields.items()).encode(),
            (json.dumps(policy, indent=2) + "\n").encode())


def refresh(root: Path, package: Path, base, profile, new, delta):
    """Stage replacements after all checks. On failure discard the entire scratch layer."""
    require(root.is_absolute() and root.resolve(strict=True) == root and root != Path("/") and
            root.is_mount() and (root / "etc").stat().st_dev == root.stat().st_dev, "not an offline mount")
    old = base["agent"]["file_hashes"]
    require(delta == changes(old, new["file_hashes"]), "wrong write list")

    def member(name):
        p = root / name
        s = p.lstat()
        require(p.resolve(strict=True) == p and stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and
                s.st_dev == root.stat().st_dev and s.st_uid == s.st_gid == 0 and
                not (s.st_mode & 0o7022), "unsafe factory file")
        return p

    def digest(data):
        return hashlib.sha256(data).hexdigest()

    require({p.name for p in (root / SEED).iterdir()} == set(old), "unexpected seed file")
    for n, expected in old.items():
        require(digest(member(f"{SEED}/{n}").read_bytes()) == expected, "installed seed changed")
    require(digest(package.read_bytes()) == new["archive_sha256"], "new package changed")
    rel = member("etc/rigpilotos-release")
    policy = member("usr/share/rigpilotos/factory-policy.json")
    text, doc = metadata(rel.read_text(), json.loads(policy.read_bytes()), base, profile)
    writes = {}
    with tarfile.open(package, "r:gz") as src:
        for name in delta:
            m = src.getmember("RigPilotAgent-Ubuntu-x64/" + name)
            require(m.isfile() and 0 < m.size <= 100_000_000, "invalid package entry")
            data = src.extractfile(m).read()
            require(digest(data) == new["file_hashes"][name], "archive member changed")
            writes[member(f"{SEED}/{name}")] = data
    require(writes[root / SEED / "VERSION"].decode().strip() == profile["agent"]["next_full_version"],
            "seed version mismatch")
    writes.update({policy: doc, rel: text})
    for p, data in writes.items():
        mode = stat.S_IMODE(p.stat().st_mode)
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as out:
            out.write(data)
            out.flush()
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
        os.replace(out.name, p)
        require(member(p.relative_to(root)).read_bytes() == data, "refresh readback failed")
    return {p.relative_to(root).as_posix(): digest(data) for p, data in writes.items()}
