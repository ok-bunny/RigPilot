"""Package a local-only maintenance kit around an independently verified Full.

Run on the matching build host. The SHA-256 argument comes from the reviewed
release record, independently of the archive's own checksum sidecar.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import importlib.util
import io
from pathlib import Path
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
VERSION = "0.9.12"


def digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def checked(condition: bool, error: str) -> None:
    if not condition:
        raise ValueError(error)


def module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    item = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(item)
    return item


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("platform", choices=["windows", "linux"])
    p.add_argument("full", type=Path)
    p.add_argument("--sha256", required=True)
    p.add_argument("--output", type=Path, required=True)
    opts = p.parse_args()
    windows = opts.platform == "windows"
    kit = HERE / opts.platform / "maintenance"
    app = opts.full
    tag = "Windows-x64" if windows else "Ubuntu-x86_64"
    extension = ".zip" if windows else ".tar.gz"
    base = f"RigPilotAgent-{VERSION}-{tag}"
    title = base + "-Bootstrap-v2-Maintenance"
    expected = base + ("-Portable" if windows else "") + extension
    checked(app.name == expected and app.is_file() and not app.is_symlink(), "wrong Full package")
    verify = module("verify_release", HERE / "verify-release-artifacts.py")
    pins = module("pairs", HERE.parent / "agent/bootstrap_pairs.py")
    checked(verify.verify_sidecar(app) == opts.sha256, "unapproved Full digest")
    if windows:
        verify.verify_windows(app, VERSION)
        script, doc = "Install-BootstrapV2.ps1", "README-Windows.md"
        helpers = ("portable-agent.ps1", "RigPilotAgentUpdater.ps1")
        with zipfile.ZipFile(app) as z:
            pair = tuple(digest(z.read("RigPilotAgent-Portable/" + n)) for n in helpers)
    else:
        verify.verify_linux(app, VERSION, online=False)
        script, doc = "Maintain.py", "README.txt"
        helpers = ("RigPilotAgentLauncher.sh", "RigPilotAgentUpdater.py")
        with tarfile.open(app, "r:gz") as tar:
            pair = tuple(digest(tar.extractfile("RigPilotAgent-Ubuntu-x64/" + n).read()) for n in helpers)
    checked(pair in pins.BOOTSTRAP_V2_PAIRS[opts.platform], "unknown bootstrap component pair")
    current = tuple(digest((HERE / opts.platform / "portable" / name).read_bytes()) for name in helpers)
    checked(pair == current, "Full does not carry this release's fixed components")
    contents = {}
    for name in (script, doc):
        path = kit / name
        checked(path.is_file() and not path.is_symlink(), "invalid maintenance input")
        contents[name] = path.read_bytes()
    pin = b"__FULL_SHA256__"
    checked(contents[script].count(pin) == 1, "invalid maintenance template")
    contents[script] = contents[script].replace(pin, opts.sha256.encode("ascii"))
    contents[app.name] = app.read_bytes()
    checked(digest(contents[app.name]) == opts.sha256, "Full changed during packaging")
    contents["SHA256SUMS"] = "".join(f"{digest(b)}  {n}\n" for n,b in contents.items()).encode("ascii")
    members = {title + "/" + n: b for n,b in contents.items()}
    buffer = io.BytesIO()
    if windows:
        with zipfile.ZipFile(buffer, "w") as z:
            for n,b in members.items():
                z.writestr(zipfile.ZipInfo(n), b)
        with zipfile.ZipFile(buffer) as z:
            checked(z.namelist() == list(members) and all(z.read(n)==b for n,b in members.items()),
                    "kit member mismatch")
    else:
        with gzip.GzipFile(fileobj=buffer, mode="wb", mtime=0, compresslevel=1) as gz:
            with tarfile.open(mode="w", fileobj=gz) as tar:
                for n,b in members.items():
                    info = tarfile.TarInfo(n)
                    info.mode = 0o644
                    info.size = len(b)
                    tar.addfile(info, io.BytesIO(b))
        buffer.seek(0)
        with tarfile.open(fileobj=buffer, mode="r:gz") as tar:
            checked(tar.getnames() == list(members) and all(
                m.isfile() and tar.extractfile(m).read()==members[m.name] for m in tar
            ), "kit member mismatch")
    target = opts.output / (title + extension)
    with target.open("xb") as handle:
        handle.write(buffer.getvalue())
    data = target.read_bytes()
    checked(data == buffer.getvalue(), "kit readback mismatch")
    line = digest(data) + "  " + target.name + "\n"
    with Path(str(target) + ".sha256").open("xb") as handle:
        handle.write(line.encode("ascii"))
    print(line, end="")


if __name__ == "__main__":
    main()
