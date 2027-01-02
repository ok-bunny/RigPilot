"""Versioned, restricted flight scripts and verified local package bindings."""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import secrets
import stat
import struct
import tarfile
import zipfile
import zlib
from contextlib import nullcontext
from functools import lru_cache
from pathlib import Path

from fastapi import HTTPException

from .database import Database, utcnow
from .managed_miners import (
    managed_package_id, managed_test_package_id, managed_version_sort_key, ManagedMinerAsset, MINER_TYPES,
    normalize_os_family, verified_script_asset,
)
from .miner_adapters import MINER_ADAPTERS
from .miner_adapters import imported as contract
from .miner_adapters import flight_scripts
from .miner_adapters.retired import is_retired_miner

CHUNK = 1024 * 1024
INVALID = (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError)


def check(ok, message, code=422):
    if not ok:
        raise HTTPException(code, message)


_MAX_FILES = 4096
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(10)), *(f"LPT{i}" for i in range(10))}
_TEXT = re.compile(r"(?:[^/]+\.(?:txt|md|cfg|ini|conf|json|toml|xml|csv|yaml|yml)|license|readme|authors|changelog|notice)", re.I)


def _parts(name: str, *, finder_metadata: bool = False) -> list[str]:
    check(0 < len(name) <= 512 and "\\" not in name and not name.startswith("/"),
          "包内路径不安全")
    parts = name.removesuffix("/").split("/")
    check(len(parts) <= 16 and all(
        (re.fullmatch(r"[a-zA-Z0-9_+@() -][a-zA-Z0-9_.+@() -]{0,119}", p)
         or (finder_metadata and i == len(parts)-1 and
             (p == ".DS_Store" or (parts[0] == "__MACOSX" and re.fullmatch(r"\._[a-zA-Z0-9_.-]{1,100}", p)))))
        and not p.endswith((" ", ".")) and p.strip() == p and p.split(".")[0].upper() not in _RESERVED
        for i, p in enumerate(parts)
    ), "包内路径名称、深度或保留名不受支持")
    return parts


def _read_entry(stream, size, target, name, system):
    if name.casefold().endswith((".bat", ".sh", ".cmd")):
        # Vendor sample scripts are inert data. Never inspect their commands
        # or let a sample become an entry point.
        check(not target and size <= 256 * 1024, "样例脚本不可作为入口且不能超过 256 KiB")
        text = stream.read(size)
        check(len(text) == size and b"\0" not in text and not text.startswith((b"MZ", b"\x7fELF")),
              "样例脚本必须是纯文本")
        return None
    digest = hashlib.sha256()
    header = b""
    while size:
        chunk = stream.read(min(size, CHUNK))
        check(chunk, "归档内容提前结束")
        header += chunk[:65536 - len(header)]
        digest.update(chunk)
        size -= len(chunk)
    if target:
        contract.validate_binary_header(header, system)
        return digest.hexdigest()
    if system == "windows" and name.lower().endswith(".dll"):
        check(header.startswith(b"MZ"), "DLL 程序库格式错误")
    elif system == "linux" and re.fullmatch(r".+\.so(?:\.\d+)*", name, re.I):
        check(header.startswith(b"\x7fELF"), "SO 程序库格式错误")
    else:
        check(_TEXT.fullmatch(name) and not header.startswith((b"#!", b"MZ", b"\x7fELF"))
              and b"\0" not in header, "请移除脚本、附加程序及不支持的文件")
    return None


def _zip_entries(file, visit):
    # Enforce the central-directory budget before ZipFile builds its index.
    file.seek(0, os.SEEK_END)
    end = file.tell() - 22
    check(end > 0, "ZIP 文件不完整")
    file.seek(end)
    sig, disk, first, on_disk, count, size, start, comment = struct.unpack("<4s4H2LH", file.read(22))
    check(sig == b"PK\x05\x06" and not (disk or first or comment) and on_disk == count
          and 0 < count <= _MAX_FILES and size <= 4 * CHUNK and start + size == end, "ZIP 目录异常或过大")
    with zipfile.ZipFile(file) as archive:
        check(len(archive.infolist()) == count, "ZIP 成员数量异常")
        for entry in archive.infolist():
            mode = entry.external_attr >> 16
            check(entry.orig_filename == entry.filename and not entry.flag_bits & 1
                  and not entry.external_attr & 0x400
                  and stat.S_IFMT(mode) in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG)
                  and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                  "ZIP 含链接、特殊文件、加密或不支持的格式")
            with archive.open(entry) as stream:
                visit(entry.filename, entry.is_dir(), entry.file_size, stream)
                check(not stream.read(1), "ZIP 成员大小不一致")


def _tar_entries(file, visit):
    # Parse bounded USTAR headers ourselves. No PAX path overrides, GNU long
    # names or sparse maps can trigger an unbounded extension-header read.
    file.seek(0)
    with gzip.GzipFile(fileobj=file, mode="rb") as stream:
        for _ in range(_MAX_FILES + 1):
            header = stream.read(512)
            check(len(header) == 512, "TAR 文件不完整")
            if header == bytes(512):
                remainder = stream.read(CHUNK + 1)
                check(512 <= len(remainder) <= CHUNK and not any(remainder), "TAR 尾部数据异常")
                return
            entry = tarfile.TarInfo.frombuf(header, "utf-8", "strict")
            check(entry.type in (tarfile.DIRTYPE, tarfile.REGTYPE, tarfile.AREGTYPE)
                  and not entry.linkname, "仅允许普通 TAR 文件和目录，请移除链接、扩展头和特殊文件")
            if entry.name in (".", "./") and entry.isdir() and entry.size == 0:
                continue
            name = entry.name
            while name.startswith("./"):
                name = name[2:]
            visit(name, entry.isdir(), entry.size, stream)
            pad = (-entry.size) % 512
            if pad:
                check(stream.read(pad) == bytes(pad), "TAR 对齐异常")
        raise HTTPException(422, "TAR 成员过多")


def inspect_package(path: Path, archive_type: str, system: str, executable: str, limit: int,
                    *, verified_stream=None, preset=None) -> str:
    seen = set()
    paths = {}
    program = None
    total = 0
    cuda_names = ("miner-cuda12", "miner-cuda13")
    allow_cuda_pair = preset == "pearlminer" and system == "linux" and executable in cuda_names
    cuda_folder = None

    def visit(raw, directory, size, stream):
        nonlocal total, program, cuda_folder
        # The vendor's Windows ZIP uses a single backslash between the release
        # directory and the leaf. Normalize only that grammar, before all path,
        # collision and duplicate checks. Mixed separators are never accepted.
        if (system == "windows" and archive_type == "zip" and executable == "onezerominer.exe"
                and re.fullmatch(r"onezerominer-win64-\d+\.\d+\.\d+\\[^/\\]+", raw)):
            raw = raw.replace("\\", "/")
        check(0 <= size <= limit - total and (not directory or not size), "包解压后过大或成员尺寸异常", 413)
        parts = _parts(raw, finder_metadata=(not directory and archive_type == "zip"
                                            and system == "windows" and preset == "pearlminer"))
        normalized = "/".join(parts).casefold()
        check(normalized not in seen and len(seen) < _MAX_FILES, "归档重复或成员过多")
        seen.add(normalized)
        for depth in range(1, len(parts) + 1):
            name = "/".join(parts[:depth])
            expected = (name, directory or depth < len(parts))
            check(paths.setdefault(name.casefold(), expected) == expected, "文件与目录冲突或存在大小写歧义")
        total += size
        leaf = parts[-1]
        cuda_file = allow_cuda_pair and leaf.casefold() in cuda_names
        if cuda_file:
            # Only these two exact native images may coexist. Check both
            # headers but bind the program digest solely to the selected one.
            check(not directory and leaf in cuda_names and
                  (cuda_folder is None or parts[:-1] == cuda_folder),
                  "Pearl CUDA 程序必须为同一目录下的原生文件，大小写须完全一致")
            cuda_folder = parts[:-1]
        if directory:
            return
        if archive_type == "zip" and system == "windows":
            if preset in ("srbminer", "xmrig") and leaf == "WinRing0x64.sys":
                # This specific vendor extra is excluded during extraction.
                # Do not extend the accepted executable/driver set.
                check(size == 14544 and hashlib.sha256(stream.read(size)).hexdigest()
                      == "11bd2c9f9e2397c9a16e0990e4ed2cf0679498fe0fd418a3dfdac60b5c160ee5",
                      "非预期附带驱动文件")
                return
            if preset == "pearlminer" and (leaf == ".DS_Store"
                    or (parts[0] == "__MACOSX" and leaf.startswith("._"))):
                check(size <= 65536 and not stream.read(size).startswith((b"MZ", b"\x7fELF", b"#!")),
                      "无效的附带元数据")
                return
        target = leaf.casefold() == executable.casefold()
        check(not target or (program is None and leaf == executable), "请指定唯一且大小写一致的程序入口")
        digest = _read_entry(stream, size, target or cuda_file, leaf, system)
        if target:
            program = digest

    try:
        contract.validate_executable(executable, system)
        check(archive_type in ("zip", "tar.gz"), "不支持的归档类型")
        # When invoked by the Controller, inspect the very descriptor that
        # passed the archive digest check, without following the path again.
        with (path.open("rb") if verified_stream is None else nullcontext(verified_stream)) as source:
            (_zip_entries if archive_type == "zip" else _tar_entries)(source, visit)
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError, OSError, EOFError,
            RuntimeError, zipfile.BadZipFile, tarfile.TarError, zlib.error, struct.error):
        raise HTTPException(422, "归档或 x86_64 程序入口校验失败") from None
    check(program, "未找到指定平台的程序入口")
    return program


def package_id(adapter_id: str, platform: str) -> str:
    return f"imported-{adapter_id}-{platform}-x64"


def require_target(agent, spec=None, options=None):
    try:
        caps = json.loads(agent["capabilities_json"])
        ver = re.fullmatch(r"(\d{1,4})\.(\d{1,4})\.(\d{1,4})", agent["agent_version"] or "")
        system = agent["os_family"].lower()
        check(system in ("windows", "linux") and ver and tuple(map(int, ver.groups())) >= (0, 9, 6)
              and isinstance(caps, list) and contract.CAPABILITY in caps
              and "managed_mining.dual_process.v1" in caps,
              "适配脚本需要 Windows 或 Linux Agent 0.9.6 及以上并上报脚本能力", 409)
        if spec is not None and contract.requires_v2(spec):
            check(tuple(map(int,ver.groups())) >= (0,9,7) and contract.CAPABILITY_V2 in caps,
                  "该脚本或 GitHub 来源需要 Agent 0.9.7 及以上的多算法脚本能力",409)
        if spec is not None and spec.get("script_key") == "onezerominer":
            check(contract.CAPABILITY_ONEZERO in caps, "此设备尚未支持 OneZeroMiner 脚本，请先更新 Agent", 409)
            if options:
                check(contract.CAPABILITY_ONEZERO_OPTIONS in caps,
                      "此设备的 Agent 不支持 OneZeroMiner 自定义参数，请升级或清空参数", 409)
        return system
    except INVALID:
        raise HTTPException(409, "无法确认设备平台或能力") from None


def values(wallet, worker, password, spec, pool_url, coin):
    try:
        contract.validate_values(wallet, worker, password, spec)
    except INVALID:
        raise HTTPException(422, "钱包、工作机名或矿池密码不符合适配参数规则") from None
    try:
        check(coin in spec["coins"], "币种与脚本算法不匹配")
        contract.validate_preset_pool(spec, pool_url, coin)
    except INVALID:
        raise HTTPException(422, "币种或矿池协议与当前适配脚本不匹配") from None


def stored_options(sheet, prefix=""):
    # Never replace malformed stored options with an empty, legacy command.
    try:
        raw = json.loads(sheet[prefix + "extra_config_json"], object_pairs_hook=_object)
        options = contract.normalize_preset_options(raw)
    except INVALID:
        raise HTTPException(409, "保存的适配脚本参数格式无效，请重新编辑飞行表") from None
    check(raw == options, "保存的适配脚本参数需要重新确认", 409)
    return options


def check_options_for_save(options, assets):
    # A CUDA selection may intentionally narrow a cross-platform flight to
    # Linux. At dispatch the exact device binding must pass independently.
    if not options:
        return
    for _, spec in assets.values():
        try:
            if contract.normalize_preset_options(options, spec) == options:
                return
        except ValueError as exc:
            if spec.get("script_key") == "onezerominer":
                raise HTTPException(422, str(exc)) from None
            continue
        except INVALID:
            continue
    raise HTTPException(422, "参数与已绑定的矿工或平台入口不兼容，请核对额外参数和平台选项")


def require_dual_target(agent):
    require_target(agent)
    caps = json.loads(agent["capabilities_json"])
    check(tuple(map(int, agent["agent_version"].split("."))) >= (0, 9, 8)
          and contract.CAPABILITY_V2 in caps and contract.CAPABILITY_SRB_DUAL in caps,
          "SRBMiner 脚本双挖需要 Agent 0.9.8 及以上并上报双挖能力", 409)


def _pair(mode, first, second, *, kind, algorithm, options, indices, other_indices):
    """Use the same two validated descriptors for saving, binding and replay."""
    if mode == "integrated":
        if kind != "imported" or second is None or indices or other_indices:
            raise ValueError("同进程双挖只能使用同一 SRBMiner 脚本，不可选卡")
        contract.validate_srb_script_pair(first, second)
        return
    if mode != "independent":
        raise ValueError("未知的脚本双挖模式")
    if kind == "imported" and second is not None:
        resource = second["resource"]
    elif kind in MINER_TYPES and second is None:
        resource = MINER_ADAPTERS.require(kind).algorithm_resource(
            algorithm, resource_kind=options.get("resource_kind"))
        if other_indices and kind != "srbminer":
            raise ValueError("该内置副矿工不支持独立选卡")
    else:
        raise ValueError("独立副路必须使用已登记的原生矿工")
    contract.validate_srb_script_independent(first, second, resource, indices, other_indices)


def check_pair_assets(mode, primary_assets, secondary_assets, primary_options, secondary_options,
                      *, kind, algorithm, indices, other_indices):
    # A pair must be runnable on at least one *common* native platform.
    platforms = set(primary_assets)
    if kind == "imported":
        platforms.intersection_update(secondary_assets)
    check(platforms, "主副矿工没有共同的原生平台包")
    for platform in sorted(platforms):
        first = primary_assets[platform][1]
        second = secondary_assets[platform][1] if kind == "imported" else None
        try:
            _pair(mode, first, second, kind=kind, algorithm=algorithm, options=secondary_options,
                  indices=indices, other_indices=other_indices)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        try:
            contract.normalize_preset_options(primary_options, first)
            if second is not None:
                contract.normalize_preset_options(secondary_options, second)
        except INVALID:
            continue
        return
    raise HTTPException(422, "主副矿工的参数无法同时用于相同平台")


def _wire_options(agent, leg):
    # Validate against the actual launch, not an edited sheet or a newer rule.
    extra = leg.get("extra_config")
    check(isinstance(extra, dict), "缺少适配脚本绑定", 409)
    try:
        spec = contract.validate_binding(extra, leg.get("miner_package"), leg.get("algorithm"),
                                         leg.get("miner_profile"))
    except INVALID:
        raise HTTPException(409, "适配脚本程序或参数绑定无效") from None
    options = extra.get("preset_options", {})
    system = require_target(agent, spec, options)
    check(spec["platform"] == system, "适配脚本程序与设备平台不一致", 409)
    return options


def _script_legs(payload):
    primary, secondary = payload.get("primary"), payload.get("secondary")
    check(isinstance(primary, dict) and primary.get("miner_type") == "imported"
          and payload.get("gpu_oc") is None and (secondary is None or isinstance(secondary, dict)),
          "脚本飞行表结构无效", 409)
    for prefix, leg in (("", primary), ("secondary_", secondary)):
        if leg is None:
            continue
        check(leg.get("execution_mode", "native") == "native", "脚本飞行表仅允许原生运行", 409)
        if leg.get("miner_type") == "imported":
            yield prefix, leg


def _wire_pair(agent, payload):
    primary, secondary = payload["primary"], payload.get("secondary")
    mode = payload.get("secondary_mode", "integrated")
    if secondary is None:
        check(mode == "integrated" and primary.get("device_indices") == [], "脚本单挖不可选卡", 409)
        return
    require_dual_target(agent)
    try:
        second = secondary["extra_config"]
        _pair(mode, primary["extra_config"]["adapter"],
              second["adapter"] if secondary["miner_type"] == "imported" else None,
              kind=secondary["miner_type"], algorithm=secondary["algorithm"], options=second,
              indices=primary["device_indices"], other_indices=secondary["device_indices"])
    except INVALID as exc:
        raise HTTPException(409, "主副路脚本绑定、算法组合或显卡分配不兼容") from exc


def check_flight(db, agent, payload, *, sheet=None, prepare=False):
    """Resolve both roles in the same transaction. Never rebind a queued command."""
    primary, secondary = payload.get("primary"), payload.get("secondary")
    if not isinstance(primary, dict) or primary.get("miner_type") != "imported":
        check(not isinstance(secondary, dict) or secondary.get("miner_type") != "imported",
              "未找到对应的 SRBMiner 脚本主路", 409)
        return []
    if sheet is not None:
        check(bool(sheet["secondary_coin"]) == (secondary is not None)
              and (sheet["secondary_mode"] or "integrated") == payload.get("secondary_mode", "integrated"),
              "脚本双挖配置已变更", 409)
    files = []
    for prefix, leg in _script_legs(payload):
        if sheet is not None:
            check(not sheet[prefix+"miner_package_id"] and sheet[prefix+"miner_type"] == "imported"
                  and leg.get("miner_profile") == sheet[prefix+"miner_profile"],
                  "脚本身份已变化，请重新应用飞行表", 409)
        if prepare:
            release = sheet[prefix+"miner_version"]
            options = stored_options(sheet, prefix)
        else:
            hosted = leg.get("miner_package")
            check(isinstance(hosted, dict), "适配脚本缺少平台包", 409)
            release = hosted.get("version")
            options = _wire_options(agent, leg)
            if sheet is not None:
                check(options == stored_options(sheet, prefix), "适配脚本参数已改变，请重新应用飞行表", 409)
        package, extra, item = bind(db, agent, leg.get("miner_profile"), release,
                                    leg.get("algorithm"), leg.get("pool_password"), options)
        values(leg.get("wallet_address"), payload.get("worker_name"), leg.get("pool_password"),
               extra["adapter"], leg.get("pool_url"), leg.get("coin"))
        if prepare:
            leg.update(miner_package=package, extra_config=extra)
        else:
            check(package == leg.get("miner_package") and extra == leg.get("extra_config"),
                  "适配或平台包与入库时的信息不一致", 409)
        files.append(item)
    _wire_pair(agent, payload)
    return files


def open_verified(path, item, plain):
    try:
        original = plain(path)
        check(original and original[2] == item["file_size"], "导入程序包缺失或大小异常", 410)
        file = os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb")
        try:
            st = os.fstat(file.fileno())
            check([st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns] == original
                  and stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "导入包身份已变化", 409)
            digest = hashlib.sha256()
            while chunk := file.read(CHUNK):
                digest.update(chunk)
            check(plain(path) == original and secrets.compare_digest(digest.hexdigest(), item["sha256"]),
                  "导入程序包摘要已变化", 409)
            file.seek(0)
            return file
        except BaseException:
            file.close()
            raise
    except OSError as exc:
        raise HTTPException(410, "已登记的程序包不可用") from exc


def _object(pairs):
    raw = dict(pairs)
    if len(raw) != len(pairs):
        raise ValueError("duplicate key")
    return raw


def _validate(spec):
    contract.validate_spec(spec)
    contract.spec_sha256(spec)
    check(spec["id"] == contract.adapter_key(spec), "适配版本标识不一致")
    for key in ("name", "executable"):
        check(not is_retired_miner(re.split(r"[\s._-]", spec[key], maxsplit=1)[0]), "该适配已停用")
    return spec


def legacy_xmrig_folder(row):
    """Resolve a relabelled test asset for read-only imports, never for writes.

    Both IDs are reconstructed independently. A database path is never used
    as the source of a directory or a release number.
    """
    if (row["source_type"] != "uploaded" or row["managed_miner_type"] != "xmrig"
            or row["managed_channel"] != "test" or row["managed_variant"] is not None
            or row["managed_os_family"] not in ("linux", "windows")
            or not isinstance(row["original_filename"], str)
            or row["download_url"] != f"/api/agent/miner-packages/{row['id']}/download"):
        return None
    filename, platform = row["original_filename"], row["managed_os_family"]
    match = re.match(r"xmrig-([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})-", filename)
    if not match or match[1] == row["version"]:
        return None
    try:
        asset = MINER_ADAPTERS.require("xmrig").asset(platform, None)
        current = managed_test_package_id("xmrig", row["version"], platform)
        original = managed_test_package_id("xmrig", match[1], platform)
        if (current == row["id"] and asset.archive_type == row["archive_type"]
                and filename == asset.filename(match[1])
                and row["storage_key"] == f"{original}/{filename}"):
            return original
    except ValueError:
        pass
    return None


def require_exclusive_folder(db, folder, owner):
    """A managed upload must never reclaim a folder still reserved by another ID."""
    prefix = folder + "/"
    conflict = db.execute(
        """SELECT 1 FROM miner_packages WHERE id<>? AND
           (id=? COLLATE NOCASE OR substr(storage_key,1,length(?))=? COLLATE NOCASE) LIMIT 1""",
        (owner, folder, prefix, prefix),
    ).fetchone()
    check(not conflict, "矿工包存储目录已被其他登记占用", 409)


def _eligible(row, spec):
    """A digest-bound preset may reuse its exact hosted native asset.

    Never turn an ordinary descriptor into permission to reclassify a
    built-in package, and never rewrite the original channel or download ID.
    """
    if (row["source_type"] != "uploaded" or spec["platform"] not in ("windows", "linux")
            or row["archive_type"] != ("zip" if spec["platform"] == "windows" else "tar.gz")
            or not row["original_filename"]
            or (row["storage_key"] != f"{row['id']}/{row['original_filename']}"
                and legacy_xmrig_folder(row) is None)
            or row["download_url"] != f"/api/agent/miner-packages/{row['id']}/download"):
        return False
    kind = row["managed_miner_type"]
    if kind is None:
        return (row["managed_os_family"] is None and row["managed_variant"] is None
                and row["managed_channel"] == "stable")
    launch = spec["launch"]
    if (launch["format"] != "preset" or launch["preset"] != kind
            or row["managed_os_family"] != spec["platform"] or row["version"] != spec["release"]
            or row["managed_channel"] not in ("stable", "test")):
        return False
    try:
        platform, variant = spec["platform"], row["managed_variant"]
        key = managed_test_package_id if row["managed_channel"] == "test" else managed_package_id
        asset = MINER_ADAPTERS.require(kind).asset(platform, variant)
        return (key(kind, spec["release"], platform, variant=variant) == row["id"]
                and asset.archive_type == row["archive_type"]
                and (kind != "pearlminer" or platform != "linux"
                     or variant == ("amd" if spec["executable"] == "miner" else "nvidia")))
    except ValueError:
        return False


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def _script(db, key):
    return db.execute("SELECT * FROM miner_scripts WHERE script_key=?", (key,)).fetchone()


def _script_body(row):
    check(row is not None, "找不到适配脚本", 404)
    try:
        bundle = json.loads(row["bundle_json"], object_pairs_hook=_object)
        meta = flight_scripts.script_meta(bundle)
        check(meta["key"] == row["script_key"] and meta["script_sha256"] == row["script_sha256"]
              and meta["script_version"] == row["script_version"], "脚本版本或摘要不一致", 409)
        return bundle, meta
    except INVALID:
        raise HTTPException(409, "已登记的适配脚本无法验证") from None


def _script_links(db, key):
    return db.execute("""SELECT * FROM miner_script_bindings WHERE script_key=?
                         ORDER BY release, platform, package_id""", (key,)).fetchall()


def _file_link(db, package_id, origin):
    return db.execute("SELECT * FROM miner_script_bindings WHERE package_id=? AND origin=?",
                      (package_id,origin)).fetchone()


def _file_row(db, package_id):
    row = db.execute("SELECT * FROM miner_packages WHERE id=?", (package_id,)).fetchone()
    check(row is not None, "未找到原始软件包", 409)
    return row


def _script_view(db, row):
    _, meta = _script_body(row)
    # Never include either the ZIP or the four source strings in public views.
    fields = ("key", "name", "script_version", "handler", "platforms", "algorithms",
              "script_sha256", "entrypoints")
    view = {key: meta[key] for key in fields}
    view["bindings"] = [
        {"package_id":r["package_id"], "sha256":r["archive_sha256"], "platform":r["platform"],
         "release":r["release"],
         **(_channel("github",r["github_prerelease"]) if r["origin"]=="github" else {})}
        for r in db.execute("""SELECT b.*, p.github_prerelease FROM miner_script_bindings b
          JOIN miner_packages p ON p.id=b.package_id WHERE b.script_key=?
          ORDER BY b.release,b.origin,b.platform""",(meta["key"],))
    ]
    return view



def package_origin(row):
    """Classify approved GitHub cache entries by immutable namespace and archive path."""
    try:
        kind, platform, variant = row["managed_miner_type"], row["managed_os_family"], row["managed_variant"]
        if (kind and row["source_type"] == "uploaded" and row["managed_channel"] == "stable"
                and platform in ("windows","linux")):
            asset = MINER_ADAPTERS.require(kind).asset(platform,variant)
            key = managed_package_id(kind,row["version"],platform,variant=variant)
            filename = asset.filename(row["version"])
            if (row["id"]==key and row["original_filename"]==filename
                    and row["archive_type"]==asset.archive_type
                    and row["storage_key"]==f"{key}/{filename}"
                    and row["download_url"]==f"/api/agent/miner-packages/{key}/download"
                    and re.fullmatch("[0-9a-f]{64}",row["sha256"])):
                return "github"
    except INVALID:
        pass
    return "local"


def _channel(origin, prerelease):
    return {"origin":origin, "prerelease":bool(prerelease),
            "label":"官方" if origin=="github" and not prerelease else "测试"}


def _asset_matches(meta, asset):
    system = asset.os_family
    if system not in meta["platforms"] or meta["handler"] != asset.miner_type:
        return False
    if meta["handler"]=="pearlminer" and system=="linux":
        return asset.variant == ("amd" if meta["entrypoints"][system]=="miner" else "nvidia")
    return asset.variant is None


def _github_assets(db, settings, target, meta, snapshot):
    """Use the trusted, nonblocking catalog snapshot and independently verified cached identities."""
    kind = meta["handler"]
    releases,_ = snapshot[kind]
    result = {}
    for release in releases:
        for asset in release.assets.values():
            if _asset_matches(meta,asset) and asset.download_url and verified_script_asset(asset):
                result[(asset.version,asset.os_family)] = asset
    rows = db.execute("""SELECT * FROM miner_packages WHERE managed_miner_type=?
                         AND managed_channel='stable'""", (kind,))
    for row in rows:
        pair=(row["version"],row["managed_os_family"])
        variant=row["managed_variant"]
        info=ManagedMinerAsset(kind,meta["name"],row["version"],row["managed_os_family"],
            row["original_filename"],row["archive_type"],None,variant,"controller_cache",
            row["sha256"],bool(row["github_prerelease"]))
        if not _asset_matches(meta,info):
            continue
        discovered = result.get(pair)
        if package_origin(row)!="github" or not verified_script_asset(info):
            if discovered and discovered.package_id==row["id"]:
                result.pop(pair,None)
            continue
        try:
            path = target(settings,row)
            require_exclusive_folder(db, row["id"], row["id"])
            require_file(path, row)
        except (OSError,HTTPException):
            result.pop(pair,None)
            continue
        if discovered:
            if (discovered.expected_sha256 and discovered.expected_sha256!=row["sha256"]):
                result.pop(pair,None)
            continue
        result[pair]=info
    return result


@lru_cache(maxsize=512)
def _preview_rows(bundle_json, release, platform, origin):
    """Bounded UI projection only. Never share a launch document or disk authority."""
    bundle=json.loads(bundle_json)
    meta=flight_scripts.script_meta(bundle)
    plans=[]
    for algorithm in flight_scripts.available_algorithms(meta,platform,release):
        try:
            spec=flight_scripts.preview_spec(bundle,release,platform,algorithm["name"],origin=origin)
            plans.append({
                "id":spec["id"], "miner_profile":"imported-"+spec["id"], "name":spec["algorithm"],
                "resource":spec["resource"], "coins":spec["coins"],
                "requires_v2":contract.requires_v2(spec), "launch":spec["launch"],
                "platforms":[platform], "programs":{platform:spec["executable"]},
            })
        except INVALID:
            continue
    return _encode(plans)


def _version_choices(db, settings, target, script, meta, snapshot):
    github=_github_assets(db,settings,target,meta,snapshot)
    choices={(release,"github",system):asset.prerelease
             for (release,system),asset in github.items()}
    local={}
    for link in _script_links(db,meta["key"]):
        if link["origin"]!="local":
            continue
        try:
            row=_file_row(db,link["package_id"])
            if _signature(target(settings,row))[2]!=row["file_size"]:
                continue
            profiles=_profiles(link)
        except (HTTPException,OSError):
            continue
        local[(link["release"],link["platform"])]=profiles
        choices[(link["release"],"local",link["platform"])]=False
    grouped={}
    for (release,origin,platform),preview in choices.items():
        try:
            plans=json.loads(_preview_rows(script["bundle_json"],release,platform,origin))
        except INVALID:
            continue
        for plan in plans:
            if origin=="local" and plan["id"] not in local[(release,platform)]:
                continue
            version=grouped.setdefault((release,origin),{
                "release":release,**_channel(origin,preview),"algorithms":{}})
            if preview and origin=="github":
                version.update(_channel("github",True))
            algorithms=version["algorithms"]
            match=algorithms.get(plan["id"])
            if match is None:
                algorithms[plan["id"]]=plan
            elif match["launch"]==plan["launch"] and match["coins"]==plan["coins"]:
                match["platforms"].append(platform)
                match["programs"].update(plan["programs"])
    result=[]
    order={a["name"]:i for i,a in enumerate(meta["algorithms"])}
    for version in grouped.values():
        version["algorithms"]=sorted(version["algorithms"].values(),key=lambda v:order[v["name"]])
        result.append(version)
    def order_key(version):
        try:
            numeric=managed_version_sort_key(meta["handler"],version["release"])
        except ValueError:
            # A generic historical upload label may predate a native release grammar.
            numeric=(0,0,0,version["release"])
        return numeric, version["origin"]=="github"
    return sorted(result,key=order_key,reverse=True)


def catalog(db, settings, target, managed):
    scripts=list(db.execute("SELECT * FROM miner_scripts ORDER BY script_key"))
    snapshot=None
    result=[]
    for script in scripts:
        view=_script_view(db,script)
        if view["handler"] in MINER_TYPES:
            if snapshot is None:
                snapshot=managed.script_snapshot()
            view.update(snapshot[view["handler"]][1])
            view["versions"]=_version_choices(db,settings,target,script,view,snapshot)
        result.append(view)
    return result


def script_labels(db):
    output={}
    for row in db.execute("""SELECT b.*, p.github_prerelease AS preview FROM miner_script_bindings b
                            JOIN miner_packages p ON p.id=b.package_id"""):
        try:
            profiles=_profiles(row)
        except HTTPException:
            continue
        for identifier in profiles:
            profile="imported-"+identifier
            existing=output.get(profile,{})
            preview=bool(existing.get("prerelease") or (row["origin"]=="github" and row["preview"]))
            output[profile]={"script_origin":row["origin"],"script_key":row["script_key"],
                         "script_sha256":row["script_sha256"],"prerelease":preview,
                         "version_label":_channel(row["origin"],preview)["label"]}
    return output


def prepare_github(body, algorithm, options, pool_url, database, settings, registered_path, plain,
                   require_live, managed, fetch):
    """Download only the requested release. Do not hold the SQLite writer or file lock over HTTPS."""
    if body.miner_type!="imported" or body.script_origin!="github":
        return None
    with database.connection() as db:
        script=_script(db,body.script_key)
        bundle,meta=_script_body(script)
        check(meta["script_sha256"]==body.script_sha256,"适配脚本已变化，请刷新版本",409)
        check(meta["handler"] in MINER_TYPES,"此脚本没有受信任的 GitHub 版本来源")
        wallet=db.execute("SELECT address,coin FROM wallets WHERE id=?",(body.wallet_id,)).fetchone()
        check(wallet is not None,"钱包不存在",404)
        check(wallet["coin"].upper()==body.coin.upper(),"飞行表币种与钱包不一致")
        candidates=_github_assets(db,settings,registered_path,meta,managed.script_snapshot())
    selected=[]
    for (release,platform),asset in candidates.items():
        if release!=body.miner_version:
            continue
        try:
            if not any(a["name"]==algorithm for a in flight_scripts.available_algorithms(meta,platform,release)):
                continue
            spec=flight_scripts.preview_spec(bundle,release,platform,algorithm,origin="github")
        except INVALID:
            continue
        check(body.miner_profile=="imported-"+spec["id"],"脚本、来源、版本与算法不匹配",409)
        values(wallet["address"],"worker",body.pool_password,spec,pool_url,body.coin)
        selected.append(asset)
    check(selected,"没有适用于该版本和算法的 GitHub 平台包，请刷新版本列表",409)
    if options:
        # Full option validation may require a compiled, digest-bound plan.
        # The second pass takes place after verification, in the save transaction.
        check(isinstance(options,dict),"脚本参数格式不正确")
    prepared=[]
    for asset in selected:
        row=fetch(asset,meta["entrypoints"][asset.os_family])
        with database.connection() as db:
            item={"package_id":asset.package_id,"sha256":row["sha256"],
                  "platform":asset.os_family,"origin":"github"}
            prepared.append(_prepare_file(db,settings,registered_path,plain,require_live,bundle,meta,item))
    return meta, prepared, {asset.package_id:asset.prerelease for asset in selected}


def commit_github(db, settings, target, plan, user, now):
    if plan is None:
        return
    meta,prepared,previews=plan
    _,current=_script_body(_script(db,meta["key"]))
    check(current["script_sha256"]==meta["script_sha256"],"脚本在下载期间变化，请刷新",409)
    count=_store_checked(db,settings,target,meta,prepared,user,now)
    for package_id, preview in previews.items():
        db.execute("""UPDATE miner_packages SET github_prerelease=?
                      WHERE id=? AND github_prerelease IS NOT ?""", (int(preview),package_id,int(preview)))
    if count:
        _verify_saved_flights(db,{k for entry in prepared for k in entry[-1]})
        _bindings_audit(db,user,"miner_script_github_cached",meta["key"],meta,count)


def check_selection(body, assets):
    sample=next(iter(assets.values()))[1]
    if body.script_origin:
        check(sample.get("origin","local")==body.script_origin and sample["script_key"]==body.script_key
              and sample["script_sha256"]==body.script_sha256,"脚本、来源或版本已变化，请刷新",409)


def _profiles(link):
    try:
        hashes = json.loads(link["profile_hashes_json"], object_pairs_hook=_object)
        check(isinstance(hashes, dict) and hashes and all(
            re.fullmatch("[0-9a-f]{32}", k) and re.fullmatch("[0-9a-f]{64}", v)
            for k, v in hashes.items()), "脚本绑定摘要异常", 409)
        return hashes
    except INVALID:
        raise HTTPException(409, "脚本绑定摘要异常") from None


def _compile(bundle, meta, row, platform, program_sha, origin):
    try:
        specs = {}
        for algorithm in flight_scripts.available_algorithms(meta, platform, row["version"]):
            spec = flight_scripts.build_spec(bundle, row["version"], platform, algorithm["name"],
                                             row["sha256"], program_sha, origin=origin)
            _validate(spec)
            check(_eligible(row, spec), "原包平台、版本或所属软件与脚本不匹配", 409)
            check(spec["id"] not in specs, "脚本算法标识不唯一", 409)
            specs[spec["id"]] = spec
        check(specs, "脚本没有可用算法", 409)
        return specs
    except INVALID:
        raise HTTPException(409, "脚本无法适配所选平台、程序版本或算法") from None


def _hashes(specs):
    return {key:contract.spec_sha256(spec) for key, spec in specs.items()}


def _bound_specs(db, link, row):
    bundle, meta = _script_body(_script(db, link["script_key"]))
    check(row["id"] == link["package_id"] and row["version"] == link["release"]
          and row["sha256"] == link["archive_sha256"] and link["script_sha256"] == meta["script_sha256"],
          "原包或脚本已变化，请核对绑定", 409)
    require_exclusive_folder(db, legacy_xmrig_folder(row) or row["id"], row["id"])
    if link["origin"]=="github":
        check(package_origin(row)=="github","GitHub 原包身份异常",409)
    specs = _compile(bundle, meta, row, link["platform"], link["program_sha256"], link["origin"])
    check(_hashes(specs) == _profiles(link), "已绑定的脚本输出发生变化", 409)
    return specs


def public(db, row):
    bindings=[]
    try:
        for link in db.execute("SELECT * FROM miner_script_bindings WHERE package_id=? ORDER BY origin",(row["id"],)):
            for key,spec in _bound_specs(db,link,row).items():
                bindings.append({**{k:v for k,v in spec.items() if k != "scripts"},
                                 "miner_profile":"imported-"+key})
        return {"script_bindings":bindings}
    except HTTPException:
        return {"script_bindings": [], "available": False, "script_invalid": True}


def _group(db, adapter_id, *, batch_cache=None):
    result = {}
    for link in db.execute("""SELECT * FROM miner_script_bindings WHERE EXISTS(
            SELECT 1 FROM json_each(CASE WHEN json_valid(profile_hashes_json)
                THEN profile_hashes_json ELSE '{}' END) WHERE key=?)""", (adapter_id,)):
        # Reuse platform validation only inside the batch's SQLite transaction.
        cache_key=(link["package_id"],link["origin"])
        cached = batch_cache.get(cache_key) if batch_cache is not None else None
        if cached is None:
            row = _file_row(db, link["package_id"])
            specs = _bound_specs(db, link, row)
            if batch_cache is not None:
                batch_cache[cache_key] = row, specs
        else:
            row, specs = cached
        check(adapter_id in specs and link["platform"] not in result, "脚本版本平台关联冲突", 409)
        result[link["platform"]] = (row, specs[adapter_id])
    return result


def active_profiles(db):
    return {"imported-"+r[0] for r in db.execute("""SELECT DISTINCT p.key FROM miner_script_bindings AS b,
        json_each(CASE WHEN json_valid(b.profile_hashes_json) THEN b.profile_hashes_json ELSE '{}' END) AS p""")
        if isinstance(r[0], str) and re.fullmatch("[0-9a-f]{32}", r[0])}


def has_binding(db, package_id):
    return db.execute("SELECT 1 FROM miner_script_bindings WHERE package_id=? LIMIT 1",(package_id,)).fetchone() is not None


def direct_package_allowed(db, row):
    if not row["managed_miner_type"]:
        check(not has_binding(db, row["id"]) and row["imported_spec_json"] is None,
              "脚本原包不能直接作为普通飞行表的程序包", 409)


def _references(db, profiles, platform, native_id=None):
    """Protect saved flights, queued claims and the last applicable installed snapshot."""
    keys = {native_id} if native_id else set()
    for identifier in profiles:
        profile = "imported-" + identifier
        check(not db.execute("""SELECT 1 FROM flight_sheets
              WHERE (miner_type='imported' AND miner_profile=?)
                 OR (secondary_miner_type='imported' AND secondary_miner_profile=?) LIMIT 1""",
              (profile, profile)).fetchone(), "该脚本版本仍被飞行表使用", 409)
        keys.add(package_id(identifier, platform))
    if native_id:
        check(not db.execute("""SELECT 1 FROM flight_sheets WHERE miner_package_id=?
            OR secondary_miner_package_id=? LIMIT 1""", (native_id,native_id)).fetchone(),
            "原包仍被飞行表使用", 409)
    if not keys:
        return
    def confirm_free(document):
        for role in ("primary", "secondary"):
            leg = document.get(role) or {}
            check((leg.get("miner_package") or {}).get("id") not in keys, "设备或未完成任务仍在使用该原包", 409)
    for agent in db.execute("SELECT id FROM agents"):
        confirm_free(_latest_document(db, agent["id"]))
    for cmd in db.execute("""SELECT payload_json FROM commands WHERE action='apply_flight_sheet'
                             AND status IN ('queued','dispatched','running')"""):
        confirm_free(json.loads(cmd[0]))


def _prepare_file(db, settings, registered_path, plain, require_live, bundle, meta, item, *, upgrading=False):
    row = _file_row(db, item["package_id"])
    platform = item["platform"]
    check(row["source_type"] == "uploaded" and row["sha256"] == item["sha256"]
          and row["archive_type"] == ("zip" if platform == "windows" else "tar.gz")
          and platform in meta["platforms"], "原包已变化或平台不受支持", 409)
    require_live(row)
    require_exclusive_folder(db, legacy_xmrig_folder(row) or row["id"], row["id"])
    origin=item.get("origin","local")
    if origin=="github":
        check(package_origin(row)=="github","此包不是已核验的官方原包",409)
    link = _file_link(db, row["id"], origin)
    if not link and origin=="local":
        check(package_origin(row)!="github","请直接从 GitHub 版本目录选择该原包",409)
    if link:
        check(link["script_key"] == meta["key"] and link["platform"] == platform
              and link["archive_sha256"] == row["sha256"] and link["release"] == row["version"],
              "该原包已绑定其他脚本或平台", 409)
        _bound_specs(db, link, row)
    else:
        check(not upgrading, "原包绑定已经改变", 409)
    path = registered_path(settings, row)
    with open_verified(path, row, plain) as source:
        signature = _signature(path)
        program = inspect_package(path, row["archive_type"], platform, meta["entrypoints"][platform],
                                  settings.max_miner_package_bytes, verified_stream=source, preset=meta["handler"])
        check(signature == _signature(path), "校验期间原包发生变化", 409)
    specs = _compile(bundle, meta, row, platform, program, origin)
    if link:
        check(program == link["program_sha256"], "脚本不能静默更改原包入口，请先解绑", 409)
    return row, link, signature, platform, program, specs


def _store_checked(db, settings, registered_path, meta, prepared, user, now, *, upgrading=False):
    changed = 0
    for original, previous, signature, platform, program, specs in prepared:
        row = _file_row(db, original["id"])
        check(dict(row) == dict(original), "校验期间原包登记已变化", 409)
        require_exclusive_folder(db, legacy_xmrig_folder(row) or row["id"], row["id"])
        path = registered_path(settings, row)
        try:
            check(signature == _signature(path), "原包在提交前已变化", 409)
        except OSError:
            raise HTTPException(409, "原包在提交前已变化") from None
        origin=next(iter(specs.values())).get("origin","local")
        prior = _file_link(db, row["id"], origin)
        check((dict(prior) if prior else None) == (dict(previous) if previous else None),
              "绑定状态已变化，请刷新", 409)
        if previous and not upgrading:
            check(_profiles(previous) == _hashes(specs), "现有绑定与所选脚本不符", 409)
            continue
        if not previous and row["managed_miner_type"] is None:
            _references(db, (), platform, row["id"])
        existing = db.execute("""SELECT package_id FROM miner_script_bindings
            WHERE script_key=? AND release=? AND platform=? AND origin=?""",
            (meta["key"], row["version"], platform, origin)).fetchone()
        check(not existing or existing[0] == row["id"], "该脚本的同一平台及版本已绑定其他原包", 409)
        if previous:
            removed = _profiles(previous).keys() - specs.keys()
            if removed:
                _references(db, removed, platform)
        db.execute("""INSERT INTO miner_script_bindings(
            package_id, origin, script_key, script_sha256, platform, release, archive_sha256,
            program_sha256, profile_hashes_json, created_by, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(package_id,origin) DO UPDATE SET
            script_sha256=excluded.script_sha256, profile_hashes_json=excluded.profile_hashes_json,
            updated_at=excluded.updated_at""",
            (row["id"], origin, meta["key"], meta["script_sha256"], platform, row["version"],
             row["sha256"], program, _encode(_hashes(specs)), user["id"], now, now))
        changed += 1
    return changed


def _bindings_audit(db, user, action, key, meta, count):
    Database.audit(db, actor=user["username"], action=action, target_type="miner_script",
                   target_id=key, details={"script_version":meta["script_version"],
                                          "script_sha256":meta["script_sha256"], "bindings":count})


def _verify_saved_flights(db, profile_ids):
    # Script upgrades cannot silently drop a coin, password field or a saved
    # option. A different valid version becomes effective only on reapply.
    batch_cache = {}
    for identifier in profile_ids:
        profile = "imported-" + identifier
        group = _group(db, identifier, batch_cache=batch_cache)
        attrs = {(s["name"],s["release"],s["algorithm"],s["resource"],tuple(s["coins"]),
                  "password" in s["launch"]["flags"]) for _, s in group.values()}
        check(len(attrs)==1, "同一脚本版本的跨平台算法、币种或密码字段不一致", 409)
        for sheet in db.execute("""SELECT fs.*,w.address AS wallet_address,sw.address AS secondary_wallet_address
              FROM flight_sheets fs JOIN wallets w ON w.id=fs.wallet_id
              LEFT JOIN wallets sw ON sw.id=fs.secondary_wallet_id WHERE fs.miner_type='imported'
              AND (fs.miner_profile=? OR (fs.secondary_miner_type='imported'
                  AND fs.secondary_miner_profile=?))""", (profile, profile)):
            try:
                groups = {}
                for prefix in ("", "secondary_"):
                    if sheet[prefix+"miner_type"] != "imported":
                        continue
                    key = sheet[prefix+"miner_profile"]
                    assets = _group(db, key[9:], batch_cache=batch_cache)
                    check(assets, "保存的算法已不可用", 409)
                    groups[prefix] = assets
                    check_options_for_save(stored_options(sheet, prefix), assets)
                    for _, spec in assets.values():
                        values(sheet[prefix+"wallet_address"], "worker", sheet[prefix+"pool_password"],
                               spec, sheet[prefix+"pool_url"], sheet[prefix+"coin"])
                if sheet["secondary_coin"]:
                    check_pair_assets(sheet["secondary_mode"], groups[""], groups.get("secondary_"),
                                      stored_options(sheet), json.loads(sheet["secondary_extra_config_json"]),
                                      kind=sheet["secondary_miner_type"], algorithm=sheet["secondary_algorithm"],
                                      indices=json.loads(sheet["device_indices_json"]),
                                      other_indices=json.loads(sheet["secondary_device_indices_json"]))
            except (HTTPException, ValueError, TypeError, KeyError):
                raise HTTPException(409, "更新后的脚本与已保存飞行表不兼容，未更改脚本") from None


def upload(raw, database, user, settings, registered_path, plain, lock, require_live):
    check(0 < len(raw) <= 65536, "适配脚本包不能超过 64 KiB", 413)
    try:
        bundle = flight_scripts.read_bundle(raw)
        meta = flight_scripts.script_meta(bundle)
    except INVALID:
        raise HTTPException(422, "请检查 ZIP 内的四个脚本文件、清单格式和脚本规则") from None
    key = meta["key"]
    with lock, database.connection() as db:
        old = _script(db, key)
        prepared = []
        if old:
            saved, prior = _script_body(old)
            if meta["script_sha256"] == prior["script_sha256"]:
                check(saved == bundle, "脚本摘要与内容不符", 409)
                return False, _script_view(db, old)
            check(meta["handler"] == prior["handler"] and meta["name"] == prior["name"],
                  "相同标识不能更改软件名称或执行方式", 409)
            check(tuple(map(int,meta["script_version"].split("."))) >
                  tuple(map(int,prior["script_version"].split("."))),
                  "请提高脚本版本号，不支持同版覆盖或降级", 409)
            for link in _script_links(db, key):
                item = {"platform":link["platform"], "origin":link["origin"], "package_id":link["package_id"],
                        "sha256":link["archive_sha256"]}
                prepared.append(_prepare_file(db, settings, registered_path, plain, require_live,
                                              bundle, meta, item, upgrading=True))
        # Expensive archive verification precedes the short write transaction.
        db.execute("BEGIN IMMEDIATE")
        current = _script(db, key)
        check((dict(current) if current else None) == (dict(old) if old else None)
              and len(_script_links(db,key)) == len(prepared), "脚本或绑定已变化，请刷新", 409)
        now = utcnow()
        db.execute("""INSERT INTO miner_scripts(script_key,script_version,script_sha256,bundle_json,
                     created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)
                     ON CONFLICT(script_key) DO UPDATE SET script_version=excluded.script_version,
                     script_sha256=excluded.script_sha256,bundle_json=excluded.bundle_json,
                     updated_at=excluded.updated_at""",
                   (key,meta["script_version"],meta["script_sha256"],_encode(bundle),user["id"],now,now))
        count = _store_checked(db,settings,registered_path,meta,prepared,user,now,upgrading=True)
        _verify_saved_flights(db,{k for entry in prepared for k in entry[-1]})
        _bindings_audit(db,user,"miner_script_updated" if old else "miner_script_registered",key,meta,count)
        return old is None, _script_view(db, _script(db, key))


def change_bindings(key, body, remove, database, user, settings, registered_path, plain, lock, require_live):
    with lock, database.connection() as db:
        script = _script(db,key)
        bundle, meta = _script_body(script)
        check(body.script_sha256 == meta["script_sha256"], "脚本已经更新，请刷新", 409)
        prepared = []
        if not remove:
            for item in body.bindings:
                check(item.origin=="local","GitHub 原包须通过官方版本目录校验，不能手动指定来源")
                prepared.append(_prepare_file(db,settings,registered_path,plain,require_live,
                                              bundle,meta,item.model_dump()))
        db.execute("BEGIN IMMEDIATE")
        current = _script(db,key)
        check(current and dict(current)==dict(script), "脚本已经更新，请刷新", 409)
        if remove:
            for item in body.bindings:
                link = _file_link(db,item.package_id,item.origin)
                check(link and link["script_key"]==key and link["script_sha256"]==body.script_sha256
                      and link["platform"]==item.platform and link["archive_sha256"]==item.sha256,
                      "原包绑定已经变化，请刷新", 409)
                row = _file_row(db,item.package_id)
                check(row["sha256"]==item.sha256, "原包已变化", 409)
                _references(db,_profiles(link),item.platform,item.package_id)
                db.execute("DELETE FROM miner_script_bindings WHERE package_id=? AND origin=?",
                           (item.package_id,item.origin))
            _bindings_audit(db,user,"miner_script_unbound",key,meta,len(body.bindings))
        else:
            count = _store_checked(db,settings,registered_path,meta,prepared,user,utcnow())
            _verify_saved_flights(db,{k for entry in prepared for k in entry[-1]})
            if count:
                _bindings_audit(db,user,"miner_script_bound",key,meta,count)
        return _script_view(db,current)


def remove_script(db, key, digest, user):
    db.execute("BEGIN IMMEDIATE")
    _, meta = _script_body(_script(db,key))
    check(meta["script_sha256"]==digest,"脚本版本已变化，请刷新",409)
    check(not _script_links(db,key),"请先解除该脚本的所有原包绑定",409)
    db.execute("DELETE FROM miner_scripts WHERE script_key=?",(key,))
    _bindings_audit(db,user,"miner_script_deleted",key,meta,0)
    return {"status":"deleted"}


def protect_delete(db, row):
    check(not has_binding(db,row["id"]), "该原包已绑定适配脚本，请先解除绑定", 409)
    # v1 cannot execute; retain references while the original device still has
    # its old flight. Historical data is never promoted to an active script.
    if row["imported_spec_json"]:
        try:
            previous = json.loads(row["imported_spec_json"], object_pairs_hook=_object)
            check(previous["platform"] in ("windows","linux")
                  and re.fullmatch("[0-9a-f]{32}",previous["id"]), "旧适配记录异常",409)
            _references(db,[previous["id"]],previous["platform"],row["id"])
        except INVALID:
            raise HTTPException(409,"旧适配记录异常，请先核实历史引用") from None


def _profile_group(db, profile, code):
    check(isinstance(profile, str) and re.fullmatch("imported-[a-f0-9]{32}", profile),
          "无效的适配版本标识", code)
    group = _group(db, profile[9:])
    check(group, "旧适配已停用或该脚本未绑定原包", code)
    return group


def record(db, profile, code=409):
    return next(iter(_profile_group(db, profile, code).values()))[1]


def check_reference(db, profile, release, algorithm, password, code=422):
    group = _profile_group(db, profile, code)
    spec = next(iter(group.values()))[1]
    check(release == spec["release"] and algorithm == spec["algorithm"],
          "矿工版本或算法与已登记的适配不一致", code)
    if password:
        check(all("password" in member["launch"]["flags"] for _, member in group.values()),
              "该适配未提供密码字段，请留空", code)
    return spec, group


def bind(db, agent, profile, release, algorithm, password, options):
    platform = require_target(agent)
    _, group = check_reference(db, profile, release, algorithm, password, code=409)
    check(platform in group, "该脚本尚未绑定此设备的原生平台包", 409)
    row, spec = group[platform]
    require_target(agent, spec, options)
    try:
        normalized = contract.normalize_preset_options(options, spec)
    except INVALID:
        raise HTTPException(409, "适配脚本参数与此设备的平台、程序入口或版本不兼容") from None
    check(normalized == options, "适配脚本参数未规范化，请重新保存", 409)
    key = package_id(spec["id"], platform)
    package = {"id": key, "managed_os_family": platform, "name": spec["name"], "version": release,
               "sha256": row["sha256"], "archive_type": row["archive_type"],
               "download_url": f"/api/agent/miner-packages/{key}/download"}
    extra = {"adapter": spec, "adapter_sha256": contract.spec_sha256(spec)}
    if normalized:
        extra["preset_options"] = normalized
    try:
        contract.validate_binding(extra, package, algorithm, profile)
    except INVALID:
        raise HTTPException(409, "无法确认适配脚本、参数和原包的绑定") from None
    return package, extra, row


def _latest_document(db, agent_id):
    # A successful stop retains the saved flight. A successful replacement
    # launch or explicit removal terminates the prior download authority.
    row = db.execute("""SELECT action,payload_json FROM commands WHERE agent_id=?
                 AND action IN ('apply_flight_sheet','remove_flight_sheet') AND status='succeeded'
                 AND created_at >= COALESCE((SELECT max(used_at) FROM agent_replacement_tokens
                       WHERE target_agent_id=?), '')
                 ORDER BY rowid DESC LIMIT 1""", (agent_id, agent_id)).fetchone()
    if row and row["action"] == "apply_flight_sheet":
        return json.loads(row["payload_json"])
    return {}


def restart_files(db, agent):
    payload = _latest_document(db, agent["id"])
    if (payload.get("primary") or {}).get("miner_type") != "imported":
        return []
    return check_flight(db, agent, payload)


def authorize_native_cache(db, agent, row):
    """A script's virtual download grant never grants the underlying native URL."""
    check(package_origin(row) == "github", "官方缓存身份已变化", 409)
    require_exclusive_folder(db, row["id"], row["id"])

    def matches(document):
        if not isinstance(document, dict):
            return False
        for role in ("primary", "secondary"):
            leg = document.get(role)
            if not isinstance(leg, dict) or leg.get("miner_type") != row["managed_miner_type"]:
                continue
            try:
                platform = normalize_os_family(agent["os_family"])
            except (ValueError,AttributeError):
                return False
            if leg.get("execution_mode") == "wsl" and platform == "windows":
                platform = "linux"
            package = leg.get("miner_package")
            if (isinstance(package, dict) and platform == row["managed_os_family"]
                    and all(package.get(k) == row[k] for k in
                            ("id", "sha256", "version", "archive_type", "download_url"))):
                return True
        return False

    if matches(_latest_document(db, agent["id"])):
        return
    for cmd in db.execute("""SELECT payload_json FROM commands WHERE agent_id=?
                             AND action='apply_flight_sheet' AND status IN ('dispatched','running')
                             AND expires_at >= ? AND created_at >= COALESCE(
                                 (SELECT max(used_at) FROM agent_replacement_tokens
                                  WHERE target_agent_id=?),'')""", (agent["id"],utcnow(),agent["id"])):
        if matches(json.loads(cmd[0])):
            return
    raise HTTPException(403, "当前设备没有该原生软件包的下载授权")


def authorize_download(db, agent, key):
    platform = require_target(agent)
    check(contract.PKG_ID.fullmatch(key) and key.endswith(f"-{platform}-x64"), "该平台包不可用", 404)
    group = _group(db, key[9:41])
    check(platform in group, "旧适配已停用或未绑定该平台包", 404)
    row, _ = group[platform]
    # The exact authorized launch (checked in _wire_options) controls download
    # capabilities. A later revision cannot strand a legitimate in-flight v1
    # download. Restart additionally requires the current script identity.
    def matches(payload):
        if (payload.get("primary") or {}).get("miner_type") != "imported":
            return False
        legs = list(_script_legs(payload))
        for prefix, leg in legs:
            # A single SRB process installs only the primary role's file.
            if prefix and payload.get("secondary_mode") != "independent":
                continue
            package = leg.get("miner_package") or {}
            if (leg.get("miner_profile") == key[:41] and package.get("id") == key
                    and package.get("sha256") == row["sha256"]):
                for _, member in legs:
                    _wire_options(agent, member)
                _wire_pair(agent, payload)
                return True
        return False

    if matches(_latest_document(db, agent["id"])):
        return row
    for cmd in db.execute("""SELECT payload_json FROM commands WHERE agent_id=?
                             AND action='apply_flight_sheet' AND status IN ('dispatched','running')
                             AND expires_at>=? AND created_at>=COALESCE((SELECT max(used_at)
                                 FROM agent_replacement_tokens WHERE target_agent_id=?),'')""",
                          (agent["id"], utcnow(), agent["id"])):
        payload = json.loads(cmd[0])
        if matches(payload):
            # A command already dispatched retains its original descriptor.
            # Updating launch rules cannot change the immutable binary.
            return row
    raise HTTPException(403, "当前设备无此平台包的有效下载任务")


@lru_cache(maxsize=128)
def _digest_match(path, signature, sha256):
    # Cache only while the identity, size, modification and change timestamps
    # stay identical. Downloads always validate their own open descriptor.
    with open_verified(path, {"file_size": signature[2], "sha256": sha256},
                       lambda p: list(_signature(p)[:4])):
        return True


def _signature(path):
    st = path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "文件身份异常", 409)
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def require_file(path, row):
    try:
        signature = _signature(path)
    except OSError:
        raise HTTPException(410, "适配包文件不可用") from None
    check(signature[2] == row["file_size"], "归档大小变化", 409)
    _digest_match(path, signature, row["sha256"])
