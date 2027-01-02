#!/usr/bin/python3 -I
"""Administrator-only migration of an existing Ubuntu systemd installation.

Only an independently verified, pinned Full release is accepted. The two
systemd units, timer, settings and device identity remain in place.
"""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time


VERSION = "0.9.15"
FULL = f"RigPilotAgent-{VERSION}-Ubuntu-x86_64.tar.gz"
FULL_SHA256 = "__FULL_SHA256__"
ROOT = Path("/opt/rigpilot-agent")
DATA = Path("/var/lib/rigpilot-agent")
CONFIG = Path("/etc/rigpilot-agent/config.json")
UNITS = Path("/etc/systemd/system")
LOCKS = Path("/run/lock")
SERVICE = "rigpilot-agent.service"
RECOVERY = "rigpilot-agent-update-recovery"
LAUNCHER = "RigPilotAgentLauncher.sh"
UPDATER = "RigPilotAgentUpdater.py"
PROGRAM = "RigPilotAgent"
HELPERS = (LAUNCHER, UPDATER)
POINTER = "active-version"
JOURNAL = ".bootstrap-maintenance"
REQUEST = "bootstrap-maintenance.json"
ACK = "bootstrap-confirmed.json"
WAIT_SECONDS = 120
MIB = 1024 * 1024
ALLOWED = {
    PROGRAM, LAUNCHER, UPDATER, "Install.sh", "Start-Portable.sh", "Remove-Systemd.sh",
    SERVICE, "rigpilot-agent-supervision.conf", RECOVERY + ".service", RECOVERY + ".timer",
    "VERSION", "README-Ubuntu.txt", "BUILD-DEPENDENCIES.txt", "SHA256SUMS", "agent-release.json",
}
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class Failure(RuntimeError):
    pass


class CompetingAgent(Failure):
    """A separate process still has the program image or configuration open."""


def require(ok, message):
    if not ok:
        raise Failure(message)


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def exists(path):
    return os.path.lexists(path)


def plain(path, *, directory=False, private=False):
    info = path.lstat()
    kind = stat.S_ISDIR(info.st_mode) if directory else (
        stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    )
    require(kind and info.st_uid == 0 and not info.st_mode & (0o077 if private else 0o022),
            f"unsafe ownership, permissions or link at {path}")
    return info


def directory_chain(path):
    for entry in reversed((path, *path.parents)):
        plain(entry, directory=True)


def read(path, limit=2*MIB, *, private=False):
    info = plain(path, private=private)
    require(0 < info.st_size <= limit, f"invalid size at {path}")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
        require(os.path.samestat(info, os.fstat(handle.fileno())), f"file changed at {path}")
        payload = handle.read(limit + 1)
        require(len(payload) == info.st_size, f"incomplete read at {path}")
        return payload


def document(blob):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), "duplicate JSON field")
        return obj
    obj = json.loads(blob.decode("utf-8-sig"), object_pairs_hook=unique)
    require(isinstance(obj, dict), "expected JSON object")
    return obj


def verify_sums(blob, files):
    expected = {f"{digest(content)}  {name}" for name, content in files.items()}
    rows = blob.decode("ascii").splitlines()
    require(len(rows) == len(expected) and set(rows) == expected, "SHA256SUMS mismatch")


def unpack(blob):
    require(digest(blob) == FULL_SHA256, "Full archive does not match the pinned release")
    prefix = "RigPilotAgent-Ubuntu-x64"
    files = {}
    seen_root = False
    total = 0
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        for item in tar:
            if item.isdir() and item.name == prefix and not seen_root:
                seen_root = True
                continue
            name = item.name.removeprefix(prefix + "/")
            total += item.size
            require(item.name == prefix + "/" + name and name in ALLOWED and name not in files
                    and item.isreg() and not item.sparse and not item.mode & 0o7022
                    and 0 < item.size <= 64*MIB and total <= 80*MIB, "unexpected Full member")
            with tar.extractfile(item) as handle:
                files[name] = handle.read()
            require(len(files[name]) == item.size, "truncated Full member")
    require(seen_root and set(files) == ALLOWED, "incomplete Full release")
    verify_sums(files.pop("SHA256SUMS"), files)
    manifest = document(files.pop("agent-release.json"))
    require(type(manifest.get("schema_version")) is int and manifest == {
        "schema_version": 1, "version": VERSION, "platform": "linux", "architecture": "x86_64",
        "files": {name: digest(content) for name, content in files.items()},
    }, "Full manifest mismatch")
    require(files["VERSION"] == (VERSION + "\n").encode("ascii")
            and files[PROGRAM][:6] == b"\x7fELF\x02\x01" and files[PROGRAM][18:20] == b"\x3e\x00"
            and all(b"# RigPilot-Bootstrap: 2" in files[n][:512].splitlines() for n in HELPERS),
            "incorrect release, architecture or Bootstrap generation")
    return files


def load_package(folder):
    files = {name: read(folder / name, 64*MIB if name == FULL else 2*MIB)
             for name in ("Maintain.py", "README.txt", FULL)}
    verify_sums(read(folder / "SHA256SUMS"), files)
    return unpack(files[FULL])


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def replace(path, blob, mode=0o600):
    fd, temporary = tempfile.mkstemp(prefix=".bootstrap-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(blob)
            handle.flush()
            os.fchmod(handle.fileno(), mode)
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        sync_dir(path.parent)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write_json(path, obj):
    replace(path, (json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8"))


@contextmanager
def locked(path):
    flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CREAT
    fd = os.open(path, flags, 0o600)
    try:
        require(os.path.samestat(plain(path), os.fstat(fd)), "lock path changed")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Failure(f"operation already in progress ({path.name})") from exc
        yield
    finally:
        os.close(fd)


def run(*command, timeout=60):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            env=ENV, cwd="/", timeout=timeout, check=True)
    return result.stdout.strip()


def systemctl(*args):
    return run("/usr/bin/systemctl", *args)


def identity():
    state = document(read(DATA / "state.json", 64*MIB, private=True))
    keys = [state.get(k) for k in ("agent_id", "agent_secret", "enrolled_at")]
    require(all(isinstance(x, str) and x for x in keys), "existing enrollment required")
    cfg = document(read(CONFIG, private=True))
    require(cfg.get("state_file") == str(DATA / "state.json"), "unexpected identity path")
    return digest(json.dumps(keys, separators=(",", ":")).encode("utf-8"))


def version(value):
    require(isinstance(value, str) and len(value) <= 63
            and re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value),
            "invalid installed version")
    return tuple(map(int, value.split(".")))


def active():
    raw = read(ROOT / POINTER, 64).decode("ascii")
    value = raw.removesuffix("\n")
    require(raw.endswith("\n") and version(value) <= version(VERSION),
            "unsafe active pointer or attempted downgrade")
    return value


def binary(value):
    version(value)
    return ROOT / "versions" / value / PROGRAM


def program_hash(value):
    exe = binary(value)
    plain(exe.parent, directory=True)
    require(plain(exe).st_mode & 0o100, "installed Agent is not executable")
    return digest(read(exe, 64*MIB))


def process(pid):
    """Validate birth, parent and image twice around the /proc executable lookup."""
    proc = Path("/proc") / str(pid)
    def stat_fields():
        row = (proc / "stat").read_bytes()
        fields = row.rpartition(b") ")[2].split()
        require(row.startswith(f"{pid} (".encode()) and len(fields) >= 20
                and fields[0] not in (b"Z", b"X"), "invalid or exiting Agent process")
        return int(fields[1]), int(fields[19])
    parent, birth = stat_fields()
    exe = Path(os.readlink(proc / "exe"))
    require((proc / "exe").samefile(exe) and stat_fields() == (parent, birth),
            "Agent process changed during inspection")
    return pid, birth, exe, parent


def service(*, recovering=False):
    names = ("ActiveState", "MainPID", "UnitFileState", "KillMode", "FragmentPath",
             "User", "Type", "ExecStart")
    rows = systemctl("show", SERVICE, *("--property=" + n for n in names))
    props = dict(row.split("=", 1) for row in rows.splitlines())
    require(props.get("KillMode") == "process" and props.get("User") == "root"
            and props.get("UnitFileState") == "enabled" and props.get("Type") == "notify"
            and props.get("FragmentPath") == str(UNITS / SERVICE)
            and f"argv[]={ROOT / LAUNCHER} --config {CONFIG} ;" in props.get("ExecStart", ""),
            "unexpected service policy, startup path or boot intent")
    pid = int(props["MainPID"])
    state = props.get("ActiveState")
    if state in {"inactive", "failed"} and pid == 0:
        return None
    if recovering and state == "activating" and pid == 0:
        # Restart=on-failure can leave a failed candidate in auto-restart
        # with no MainPID. Cancel only this verified unit's pending job.
        systemctl("stop", SERVICE)
        return service()
    require((state == "active" or (recovering and state == "activating")) and pid > 1,
            "Agent service is transitioning, retry after it settles")
    return process(pid)


def no_competing_process(instance, *, recovering=False):
    # PyInstaller's onefile parent is legitimate. No other Agent with this
    # installation root or its fixed configuration may compete for the identity.
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        pid = int(proc.name)
        try:
            path = Path(os.readlink(proc / "exe"))
            if path.name != PROGRAM:
                continue
            if not path.is_relative_to(ROOT / "versions"):
                argv = (proc / "cmdline").read_bytes().split(b"\0")
                if os.fsencode(CONFIG) not in argv and b"--config=" + os.fsencode(CONFIG) not in argv:
                    continue
        except (FileNotFoundError, ProcessLookupError):
            continue
        if not (instance and pid in (instance[0], instance[3]) and path == instance[2]):
            raise CompetingAgent(f"another Agent process is still present (PID {pid})")
    require(service(recovering=recovering) == instance, "Agent service changed during inspection")


def wait_for_exclusive_agent(instance, *, recovering=False):
    """A short-lived helper may still be exiting after a successful --version.

    Never stop an extra process. Require an entirely clean new scan of the
    original service instance before doing any service operation.
    """
    deadline = time.monotonic() + 12
    while True:
        try:
            no_competing_process(instance, recovering=recovering)
            return
        except CompetingAgent:
            if time.monotonic() >= deadline:
                raise
            require(service(recovering=recovering) == instance,
                    "Agent service changed during handoff")
            time.sleep(.25)


def stop(instance, *, recovering=False):
    with locked(DATA / ".miner-update-intent.lock"):
        wait_for_exclusive_agent(instance, recovering=recovering)
        systemctl("stop", SERVICE)
        require(service() is None, "Agent service did not stop")
        # The onefile parent may still be finishing its private extraction cleanup.
        deadline = time.monotonic() + 12
        while True:
            try:
                no_competing_process(None)
                return
            except Failure:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(.25)


def start(value):
    no_competing_process(None)
    systemctl("start", SERVICE)
    instance = service()
    require(instance and instance[2] == binary(value), "Agent failed to start from the expected slot")
    no_competing_process(instance)
    return instance


def check_layout():
    for path in (ROOT / "versions", DATA, CONFIG.parent, UNITS, UNITS / (SERVICE + ".d")):
        directory_chain(path)
    require(stat.S_IMODE(plain(DATA, directory=True).st_mode) == 0o700,
            "Agent data root must be private")
    for unit in (SERVICE, RECOVERY + ".timer", RECOVERY + ".service",
                 SERVICE + ".d/supervision.conf"):
        plain(UNITS / unit)
    for name in HELPERS:
        require(stat.S_IMODE(plain(ROOT / name).st_mode) == 0o755,
                "unexpected installed helper permissions")
    require(stat.S_IMODE(plain(ROOT / POINTER).st_mode) == 0o644, "unsafe pointer permissions")
    systemctl("is-enabled", "--quiet", RECOVERY + ".timer")
    systemctl("is-active", "--quiet", RECOVERY + ".timer")
    for path in (ROOT / "pending-update.json", ROOT / "updater-state.json",
                 DATA / ".state.json.enrollment-pending", DATA / ".state.json.replacement-pending"):
        require(not exists(path), "finish the existing update, recovery or enrollment first")
    updates = DATA / "agent-updates"
    for path in (updates, updates / "staged", updates / "miner-resume"):
        if exists(path):
            plain(path, directory=True)
    require(not any((updates / "miner-resume").glob("*.json")),
            "an existing miner resume decision requires attention")
    for job in (updates / "staged").glob("*"):
        if re.fullmatch("[0-9a-f]{32}", job.name):
            plain(job, directory=True)
            require(exists(job / "activation-result.json") or not any(
                exists(job / name) for name in ("updater-ready.json", "activation-arm.json")
            ), "an earlier update is not finalized")


def marker(files, nonce):
    return {"id": nonce, "version": VERSION, "agent_sha256": digest(files[PROGRAM]),
            "launcher_sha256": digest(files[LAUNCHER]), "updater_sha256": digest(files[UPDATER])}


def prepare(files):
    check_layout()
    require(not any(exists(DATA / name) for name in (REQUEST, ACK)),
            "unresolved bootstrap request or confirmation")
    old = active()
    current = service()
    require(current and current[2] == binary(old), "existing Agent must be active in its own slot")
    wait_for_exclusive_agent(current)
    old_pair = {n: read(ROOT / n, MIB) for n in HELPERS}
    request = marker(files, secrets.token_hex(16))
    new_slot = not exists(binary(VERSION).parent)
    if not new_slot:
        require(program_hash(VERSION) == request["agent_sha256"], "different bytes in target slot")
    old_hash = program_hash(old)
    bound = identity()
    if old == VERSION and all(old_pair[n] == files[n] for n in HELPERS):
        return None, current
    require(shutil.disk_usage(ROOT).free >= (len(files[PROGRAM]) if new_slot else 0) + 8*MIB
            and shutil.disk_usage(DATA).free >= 8*MIB, "insufficient free space for safe rollback")
    tx = {"schema": 1, "previous": old, "previous_sha256": old_hash, "identity": bound,
          "restore": {n: base64.b64encode(old_pair[n]).decode("ascii") for n in HELPERS},
          "restore_sha256": {n: digest(old_pair[n]) for n in HELPERS}, "probe": request,
          "new_slot": new_slot, "committed": False}
    return tx, current


def validate(tx, files):
    old = tx["previous"]
    nonce = tx["probe"]["id"]
    require(tx["schema"] == 1 and type(tx["committed"]) is bool and type(tx["new_slot"]) is bool
            and isinstance(nonce, str) and re.fullmatch("[a-f0-9]{32}", nonce)
            and tx["probe"] == marker(files, nonce)
            and not (tx["new_slot"] and old == VERSION), "inconsistent maintenance journal")
    require(active() in {old, VERSION} and program_hash(old) == tx["previous_sha256"]
            and identity() == tx["identity"], "installation or enrolled identity changed")
    pair = {n: base64.b64decode(tx["restore"][n], validate=True) for n in HELPERS}
    for name in HELPERS:
        require(digest(pair[name]) == tx["restore_sha256"][name]
                and read(ROOT / name, MIB) in (pair[name], files[name]),
                "unexpected change in protected Bootstrap components")
    return pair


def candidate_ready(tx, files):
    validate(tx, files)
    require(active() == VERSION and program_hash(VERSION) == tx["probe"]["agent_sha256"]
            and all(read(ROOT / n, MIB) == files[n] for n in HELPERS),
            "installed components differ from the approved package")


def cleanup(tx):
    for name in (REQUEST, ACK):
        path = DATA / name
        if exists(path):
            obj = document(read(path, 4096, private=True))
            require(obj.get("id") == tx["probe"]["id"], "unrelated maintenance marker found")
            path.unlink()
    sync_dir(DATA)
    (ROOT / JOURNAL).unlink()
    sync_dir(ROOT)


def stage_slot(tx, files):
    exe = binary(VERSION)
    if tx["new_slot"]:
        slot = exe.parent
        staging = slot.parent / (".bootstrap-" + tx["probe"]["id"])
        staging.mkdir(mode=0o700)
        replace(staging / PROGRAM, files[PROGRAM], 0o755)
        staging.chmod(0o755)
        sync_dir(staging)
        require(not exists(slot), "target slot appeared concurrently")
        staging.rename(slot)
        sync_dir(slot.parent)
    require(program_hash(VERSION) == tx["probe"]["agent_sha256"], "candidate copy failed")
    require(run(str(exe), "--version", timeout=30) == f"RigPilot Agent {VERSION}",
            "candidate version self-check failed")


def discard_candidate(tx):
    if not tx["new_slot"]:
        return
    slot = binary(VERSION).parent
    staging = slot.parent / (".bootstrap-" + tx["probe"]["id"])
    for folder in (slot, staging):
        if exists(folder):
            plain(folder, directory=True)
            for path in folder.iterdir():
                plain(path)
                if path.name == PROGRAM:
                    require(digest(read(path, 64*MIB)) == tx["probe"]["agent_sha256"],
                            "candidate slot changed, keeping journal")
                else:
                    require(folder == staging and re.fullmatch(r"\.bootstrap-[a-z0-9_]{8}", path.name),
                            "unexpected file in candidate slot")
                path.unlink()
            folder.rmdir()
            sync_dir(folder.parent)


def rollback(tx, files):
    old = tx["previous"]
    original = validate(tx, files)
    current = service(recovering=True)
    if current:
        require(current[2] in {binary(old), binary(VERSION)}, "unrelated service process")
        if (current[2] != binary(old) or active() != old
                or any(read(ROOT / n, MIB) != original[n] for n in HELPERS)):
            stop(current, recovering=True)
            current = None
    if not current:
        no_competing_process(None)
        for name in HELPERS:
            if read(ROOT / name, MIB) != original[name]:
                replace(ROOT / name, original[name], 0o755)
        if active() != old:
            replace(ROOT / POINTER, (old + "\n").encode("ascii"), 0o644)
        current = start(old)
    require(current[2] == binary(old) and active() == old and identity() == tx["identity"]
            and all(read(ROOT / n, MIB) == original[n] for n in HELPERS),
            "could not verify rollback")
    no_competing_process(current)
    discard_candidate(tx)
    cleanup(tx)
    print("Restored previous Agent and service. Verify its connection separately.", flush=True)


def confirm(tx, files, instance, deadline):
    while time.monotonic() < deadline:
        require(service() == instance, "candidate process exited or was replaced")
        if exists(DATA / ACK):
            ack = document(read(DATA / ACK, 4096, private=True))
            require(type(ack.get("heartbeats")) is int and type(ack.get("pid")) is int
                    and ack == {**tx["probe"], "heartbeats": 2, "pid": instance[0]}
                    and document(read(DATA / REQUEST, 4096, private=True)) == tx["probe"],
                    "candidate confirmation does not match the transaction")
            candidate_ready(tx, files)
            no_competing_process(instance)
            return
        time.sleep(1)
    raise Failure("timed out waiting for two authenticated heartbeats")


def maintain(files, apply):
    if exists(ROOT / JOURNAL):
        check_layout()
        tx = document(read(ROOT / JOURNAL, 4*MIB, private=True))
        validate(tx, files)
        if not apply:
            raise Failure("interrupted maintenance found, use --apply to finish recovery")
        if tx["committed"]:
            candidate_ready(tx, files)
            cleanup(tx)
            print("Completed cleanup of the previously confirmed installation.")
            return
        rollback(tx, files)
        raise Failure("interrupted migration recovered, inspect the service before retrying --apply")
    tx, old_process = prepare(files)
    if tx is None:
        print("This installation already uses the packaged Agent and Bootstrap v2.")
        return
    print(f"Preflight passed for {tx['previous']} -> {VERSION}.", flush=True)
    if not apply:
        return
    write_json(ROOT / JOURNAL, tx)
    try:
        stage_slot(tx, files)
        validate(tx, files)
        require(service() == old_process and active() == tx["previous"], "Agent changed before stop")
        print("Stopping the verified Agent service.", flush=True)
        stop(old_process)
        check_layout()
        validate(tx, files)
        require(not any(exists(DATA / n) for n in (REQUEST, ACK)), "concurrent maintenance marker")
        for name in HELPERS:
            replace(ROOT / name, files[name], 0o755)
        replace(ROOT / POINTER, (VERSION + "\n").encode("ascii"), 0o644)
        candidate_ready(tx, files)
        write_json(DATA / REQUEST, tx["probe"])
        print("Starting the candidate and waiting for two authenticated heartbeats.", flush=True)
        instance = start(VERSION)
        deadline = time.monotonic() + WAIT_SECONDS
        confirm(tx, files, instance, deadline)
        write_json(ROOT / JOURNAL, {**tx, "committed": True})
    except (Exception, KeyboardInterrupt):
        if not document(read(ROOT / JOURNAL, 4*MIB, private=True))["committed"]:
            print("Maintenance interrupted. Restoring the previous installation.", file=sys.stderr)
            rollback(tx, files)
        raise
    cleanup(tx)
    print(f"Agent {VERSION} and Bootstrap v2 confirmed with two authenticated heartbeats.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="maintain or recover the existing service")
    args = parser.parse_args()
    require(os.geteuid() == 0 and platform.system() == "Linux"
            and platform.machine() in ("x86_64", "amd64") and sys.flags.isolated,
            "use sudo /usr/bin/python3 -I ./Maintain.py on Ubuntu x86_64")
    os.umask(0o077)
    folder = Path(__file__).resolve(strict=True).parent
    directory_chain(folder)
    files = load_package(folder)
    directory_chain(LOCKS.parent)
    info = LOCKS.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0
            and (not info.st_mode & 0o022 or info.st_mode & stat.S_ISVTX),
            "unsafe system lock directory")
    with locked(LOCKS / "rigpilot-agent-install.lock"), locked(LOCKS / "rigpilot-agent-update.lock"):
        maintain(files, args.apply)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as exc:
        # Do not print decoded state, configuration, subprocess output or credentials.
        print(f"Maintenance stopped: {exc if isinstance(exc, Failure) else type(exc).__name__}",
              file=sys.stderr)
        if exists(ROOT / JOURNAL):
            print("Recovery is incomplete. Preserve the journal and rerun this package with --apply.",
                  file=sys.stderr)
        sys.exit(1)
