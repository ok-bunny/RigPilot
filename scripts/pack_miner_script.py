"""Check and package a reusable flight script. No fetching or miner execution."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import zipfile

from server.miner_adapters.flight_scripts import (
    MAX_FILE, MAX_ZIP, MEMBERS, build_spec, read_bundle, script_meta,
)
from server.miner_adapters.telemetry import decode_hive, normalize


def _read(path: Path, limit: int) -> bytes:
    if path.resolve() != path.absolute() or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("只能读取本机普通文件")
    with path.open("rb") as stream:
        value = stream.read(limit + 1)
    if len(value) > limit:
        raise ValueError("文件过大")
    return value


def archive(folder: Path) -> bytes:
    if (folder.resolve() != folder.absolute() or not folder.is_dir()
            or {member.name for member in folder.iterdir()} != set(MEMBERS)):
        raise ValueError("源码目录必须且只能包含四个适配文件")
    target = io.BytesIO()
    with zipfile.ZipFile(target, "w") as pkg:
        for name in MEMBERS:
            item = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            pkg.writestr(item, _read(folder / name, MAX_FILE))
    result = target.getvalue()
    read_bundle(result)
    return result


def check_sample(bundle, sample: bytes, platform: str, release: str, algorithm: str):
    # Synthetic content identities. These are for checking the mapping only.
    spec = build_spec(bundle, release, platform, algorithm, "0" * 64, "1" * 64)
    plan = spec["telemetry"]
    timing = dict(now=100, sampled_at=100, process_verified=True)
    if plan["kind"] == "hive_json":
        data = decode_hive(sample, **timing)
    else:
        data = normalize(plan["profile"], sample, roles={algorithm: "primary"}, **timing)
    rows = data["hashrate_details"]
    if (data["status"] != "ok" or len(rows) != 1 or rows[0]["algorithm"] != algorithm
            or rows[0]["hashrate"] is None):
        raise ValueError("样本与算法、格式或单位不匹配")
    row = rows[0]
    return dict(algorithm=algorithm, rate=row["hashrate"], unit=row["hashrate_unit"],
                shares=row.get("shares"), source=plan["kind"])


def main(argv=None):
    ap = argparse.ArgumentParser(description="离线校验脚本目录或脚本包，可生成不含原包的 ZIP。")
    ap.add_argument("source", type=Path)
    ap.add_argument("--output", type=Path)
    ap.add_argument("--sample", type=Path)
    ap.add_argument("--platform", choices=("windows", "linux"))
    ap.add_argument("--release")
    ap.add_argument("--algorithm")
    ns = ap.parse_args(argv)
    try:
        content = archive(ns.source) if ns.source.is_dir() else _read(ns.source, MAX_ZIP)
        bundle = read_bundle(content)
        result = script_meta(bundle)
        result["zip_sha256"] = hashlib.sha256(content).hexdigest()
        if any([ns.sample, ns.platform, ns.release, ns.algorithm]):
            if not all([ns.sample, ns.platform, ns.release, ns.algorithm]):
                raise ValueError("校验样本时请同时指定平台、软件版本和算法")
            result["sample"] = check_sample(bundle, _read(ns.sample, 512 * 1024), ns.platform,
                                            ns.release, ns.algorithm)
        if ns.output:
            if ns.output.suffix.lower() != ".zip" or ns.output.parent.resolve() != ns.output.parent.absolute():
                raise ValueError("输出必须是普通目录内的新 ZIP 文件")
            with ns.output.open("xb") as stream:
                stream.write(content)
    except (KeyError, OSError, ValueError, TypeError, OverflowError) as exc:
        print(json.dumps({"ok": False, "reason": str(exc) if type(exc) is ValueError else "请检查文件与参数"},
                         ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, **result}, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
