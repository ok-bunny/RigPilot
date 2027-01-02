"""Shared validation for versioned original packages and portable flight scripts."""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import struct
from typing import Any, Mapping

from .retired import is_retired_miner
from .validation import (
    EXTRA_ARGS_RESERVED_FLAGS,
    normalize_extra_args, parse_extra_args, parse_pool_endpoint, validate_option_value,
)

CAPABILITY = "managed_mining.flight_scripts.v1"
CAPABILITY_V2 = "managed_mining.flight_scripts.v2"
CAPABILITY_SRB_DUAL = "managed_mining.flight_scripts.srb_dual.v1"
CAPABILITY_ONEZERO = "managed_mining.flight_scripts.onezerominer.v1"
CAPABILITY_ONEZERO_OPTIONS = "managed_mining.flight_scripts.onezerominer.options.v1"
ONEZERO_SCHEMES = ("stratum+tcp", "stratum+ssl", "stratum+tls", "tcp", "ssl")
# Native trust boundaries; releases and algorithms come from the script and selected archive.
_STATISTICS = {"srbminer": "http_json", "xmrig": "http_json", "pearlminer": "pearl_log"}
_SRB_CPU_FIELDS = frozenset({"keepalive", "extended_log", "cpu_threads", "cpu_threads_reduce",
                             "cpu_threads_intensity", "huge_pages", "randomx_1gb_pages", "extra_args"})
_PRESET_FIELDS = {
    "srbminer": frozenset({"keepalive", "extended_log", "pearl_k1", "extra_args"}),
    "xmrig": frozenset({"cpu_threads", "cpu_max_threads_hint", "huge_pages", "randomx_1gb_pages",
                        "keepalive", "pause_on_battery", "extra_args"}),
    "pearlminer": frozenset({"gpu_backend", "cuda_variant", "extra_args"}),
}
# A preset selects its already-bound program. Options cannot redirect a
# single CUDA entry to the other executable present in a dual-build archive.
_PEARL_ENTRIES = {
    ("windows", "miner.exe"): ("nvidia", "auto"),
    ("linux", "miner"): ("amd", "auto"),
    ("linux", "miner-cuda12"): ("nvidia", "cuda12"),
    ("linux", "miner-cuda13"): ("nvidia", "cuda13"),
}
_PROTECTED_FLAGS = frozenset().union(*EXTRA_ARGS_RESERVED_FLAGS.values())
_PROTECTED_WORDS = frozenset("""
    address algo algorithm api auth background bind boot certificate cert cmd coin command config
    configuration control cuda daemon daemonize destination device devices directory dir donate
    endpoint env exec execute executable file fork hook host http https identity include json key
    launch listen load log logfile login minername module net network oc opencl output pass password
    passwd path pid plugin pool pools port power proxy reboot remote restart rig rpc script server
    service shell shutdown socks socks5 ssl startupscript stratum syslog tcp telemetry tls token
    url user username userpass wallet watchdog web webhook worker workers
    cclock clock clocks coffset fan frequency fclock lock mclock moffset offset overclock plimit
    voltage reset msr wrmsr rdmsr redirect tunnel scheduler commandline
    xbar msvdd vmin vmax vddc mvdd vddci mvddc socclk coreclk memclk dclock sclock
    powerlimit voltageoffset loader loadlib export topology tui interactive
""".split())
PROFILE = "imported"
POOL_SCHEMES = ("stratum+tcp", "stratum+ssl", "stratum+tls", "stratum", "tcp", "ssl", "pearl")
_PF_POOLS = {
    "quantus": ("pearl", "stratum+tcp", "stratum+ssl", "stratum+tls"),
    "proxima": ("pearl",),
    "tenrai": ("stratum+tls", "stratum+ssl"),
}
_HEX = re.compile(r"[0-9a-f]{64}")
PKG_ID = re.compile(r"imported-[a-f0-9]{32}-(?:windows|linux)-x64")
_RESERVED = frozenset({
    "cmd", "powershell", "pwsh", "bash", "sh", "zsh", "csh", "curl", "wget", "explorer",
    "python", "python3", "perl", "node", "php", "lua", "ruby", "sudo", "env", "systemctl",
    "wscript", "cscript", "regsvr32", "rundll32", "msiexec", "nvidia-smi", "wsl", "mshta",
    "con", "aux", "prn", "nul", "rigpilotagent", "rigpilotagentupdater", "onezero",
})
_ARGV = {
    "pool": ("--pool", "-o", "--url", "--server"),
    "user": ("--user", "-u", "--wallet", "--address"),
    "password": ("--pass", "-p", "--password"),
    "algorithm": ("--algo", "-a", "--algorithm"),
    "worker": ("--worker", "-w", "--rig-id", "--worker-name"),
    "api": ("--api-port", "--http-port", "--api-bind", "--api", "--api-bind-http"),
}
_JSON = {
    "pool": ("url", "pool", "server"),
    "user": ("user", "wallet", "address"),
    "password": ("pass", "password"),
    "algorithm": ("algorithm", "algo"),
    "worker": ("worker", "rig_id"),
    "api": ("api_port", "http_port", "api_bind"),
}
_FIELDS = frozenset({
    "version", "id", "name", "release", "resource", "algorithm", "platform",
    "executable", "program_sha256", "archive_sha256", "launch", "telemetry",
    "scripts", "coins", "script_sha256", "script_key", "script_version",
})


def _check(ok: bool, msg: str) -> None:
    if not ok:
        raise ValueError(msg)


def validate_executable(name: Any, platform: str) -> str:
    _check(platform in ("windows", "linux"), "不支持的原生平台")
    _check(isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._+-]{0,94}", name)
           and ".." not in name and not name.endswith("."), "程序入口必须是单个文件名")
    win = platform == "windows"
    _check(win == name.lower().endswith(".exe"), "Windows 需要 .exe，Linux 需要原生 ELF")
    stem = (name[:-4] if win else name).lower()
    _check(not stem.endswith((".exe", ".dll", ".sh", ".ps1", ".bat", ".cmd", ".py",
                              ".pl", ".so", ".js", ".vbs", ".msi", ".lnk", ".com"))
           and stem.split(".")[0] not in _RESERVED
           and not re.fullmatch(r"(?:lpt|com)\d(?:\..*)?", stem)
           and not is_retired_miner(stem)
           and (not stem.startswith("onezero") or name == ("onezerominer.exe" if win else "onezerominer")),
           "程序入口已停用或类型不受支持")
    return name


def validate_binary_header(header_bytes: bytes, platform: str) -> None:
    """Check the native x86_64 executable type before caching/launching it."""
    b = header_bytes
    _check(isinstance(b, bytes) and len(b) >= 64, "程序头不完整")
    if platform == "windows":
        offset = int.from_bytes(b[60:64], "little")
        _check(b[:2] == b"MZ" and 64 <= offset <= len(b)-26 and b[offset:offset+4] == b"PE\0\0",
               "Windows 需要有效的 PE 程序")
        machine, sections, _, _, _, size, flags = struct.unpack_from("<HHIIIHH", b, offset+4)
        _check(machine == 0x8664 and 0 < sections <= 96 and flags & 2 and not flags & 0x2000
               and size >= 112 and b[offset+24:offset+26] == b"\x0b\x02",
               "Windows 需要 x64 PE32+ 可执行程序")
    elif platform == "linux":
        _check(b[:7] == b"\x7fELF\x02\x01\x01" and b[16:18] in (b"\x02\x00", b"\x03\x00")
               and b[18:20] == b"\x3e\x00" and int.from_bytes(b[24:32], "little") != 0
               and b[52:54] == b"\x40\x00", "Linux 需要 x86_64 ELF 可执行程序")
    else:
        raise ValueError("未知程序平台")


def validate_launch(launch: Any, telemetry_kind: str) -> dict:
    if isinstance(launch, dict) and launch.get("format") == "preset":
        key = launch.get("preset")
        _check(set(launch) == {"format", "preset", "flags"} and isinstance(key, str)
               and key in _STATISTICS and telemetry_kind == _STATISTICS[key],
               "启动预设或统计来源不匹配")
        # The editor uses this marker to show the pool password input.
        # Actual flags and file paths are constructed by the trusted handler.
        _check(launch["flags"] == ({} if key == "pearlminer" else {"password": "--password"}),
               "预设不接受额外启动参数")
        return launch
    _check(isinstance(launch, dict) and launch.get("format") in ("argv", "json"),
           "启动方式仅支持参数或 JSON")
    fields = {"format", "flags"}
    controls = _ARGV
    if launch["format"] == "json":
        fields.add("config_flag")
        controls = _JSON
        _check(launch.get("config_flag") in ("--config", "-c"), "JSON 配置参数不支持")
    flags = launch.get("flags")
    _check(set(launch) == fields and isinstance(flags, dict) and
           {"pool", "user"} <= flags.keys() <= controls.keys(),
           "启动字段不完整或含未授权的参数")
    for key, flag in flags.items():
        _check(flag in controls[key], "请使用受支持的启动参数或配置键")
    _check(("api" in flags) == (telemetry_kind != "pearl_log"), "本地统计接口与启动参数不匹配")
    return launch


def validate_telemetry(telemetry: Any) -> dict:
    from .telemetry import validate_profile
    _check(isinstance(telemetry, dict) and set(telemetry) == {"kind", "profile", "path"},
           "统计描述字段不正确")
    kind, path, profile = (telemetry[k] for k in ("kind", "path", "profile"))
    _check(kind in ("http_json", "pearl_log", "hive_json"), "统计来源不支持")
    if kind == "pearl_log":
        _check(path == "", "日志位置由 Agent 管理")
    else:
        _check(isinstance(path, str) and re.fullmatch(r"/[a-zA-Z0-9._/-]{0,127}", path)
               and "//" not in path and not set(path.split("/")).intersection({".", ".."}),
               "仅允许本机 API 的绝对路径，不含主机、参数和跳转")
    if kind == "hive_json":
        _check(profile == {}, "Hive 统计格式固定")
    else:
        _check(isinstance(profile, dict) and profile.get("source") == kind,
               "统计来源与映射描述不一致")
        validate_profile(profile)
    return telemetry


def requires_v2(spec: Mapping[str, Any]) -> bool:
    """Only call on a trusted editor projection or a reconstructed, validated spec."""
    return spec.get("requires_v2") is True or spec.get("origin") == "github"


def _native_preset(spec: Mapping[str, Any]) -> str | None:
    launch = spec["launch"]
    return launch.get("preset") if launch["format"] == "preset" else None


def validate_srb_script_pair(primary_spec: dict, secondary_spec: dict) -> None:
    """Compare two independently validated bindings for one SRBMiner instance."""
    from .srb_catalog import srb_dual_pair_supported

    _check(_native_preset(primary_spec) == _native_preset(secondary_spec) == "srbminer",
           "同进程双挖仅支持原生 SRBMiner 适配脚本")
    fields = ("script_key", "script_version", "script_sha256", "platform", "release",
              "archive_sha256", "program_sha256", "executable")
    _check(all(primary_spec[k] == secondary_spec[k] for k in fields)
           and primary_spec.get("origin", "local") == secondary_spec.get("origin", "local"),
           "同进程双挖必须使用同一脚本、来源、版本和平台原包")
    first, second = primary_spec["algorithm"], secondary_spec["algorithm"]
    _check(first != second and srb_dual_pair_supported(
        first, second, primary_spec["resource"], secondary_spec["resource"]),
        "SRBMiner 不支持这两个算法的同进程双挖组合或顺序")


def validate_srb_script_independent(primary_spec: dict, secondary_spec: dict | None,
                                    secondary_resource: str, primary_indices: list,
                                    secondary_indices: list) -> None:
    """Independent jobs may share a release, never the same GPU."""
    _check(_native_preset(primary_spec) == "srbminer", "脚本双挖主路必须使用 SRBMiner")
    _check(secondary_resource in ("cpu", "gpu"), "无法确认副路运行资源")
    if secondary_spec is not None:
        _check(_native_preset(secondary_spec) in _STATISTICS
               and secondary_spec["platform"] == primary_spec["platform"]
               and secondary_spec["resource"] == secondary_resource,
               "独立副路需要同平台的原生适配脚本")
    for indices in (primary_indices, secondary_indices):
        _check(isinstance(indices, list) and len(indices) <= 32
               and all(type(i) is int and 0 <= i < 32 for i in indices)
               and len(set(indices)) == len(indices), "独立双挖的显卡索引无效")
    if primary_spec["resource"] == secondary_resource == "gpu":
        _check((secondary_spec is None or _native_preset(secondary_spec) == "srbminer")
               and primary_indices and secondary_indices
               and set(primary_indices).isdisjoint(secondary_indices),
               "双 GPU 独立挖矿要求两路都能指定显卡，索引不能为空或重叠")
    else:
        _check(not primary_indices and not secondary_indices, "仅独立双 GPU 任务可在脚本飞行表中选卡")


def adapter_key(spec: Mapping[str, Any]) -> str:
    """Same program release on two native platforms has one editor identity."""
    origin = spec.get("origin", "local")
    _check(origin in ("local", "github"), "未知软件来源")
    # Preserve every existing local ID. A same-numbered upstream release
    # must never replace its local counterpart on a saved flight or restart.
    fields = ["flight-script-v1" if origin == "local" else "flight-script-github-v1"]
    for k in ("script_key", "name", "release", "algorithm", "resource"):
        value = spec.get(k)
        _check(isinstance(value, str) and 0 < len(value) <= 80, "缺少矿工版本身份")
        fields.append(value.casefold())
    return hashlib.sha256(json.dumps(fields, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()[:32]


def validate_spec(spec: Any) -> dict:
    from .flight_scripts import build_spec
    _check(type(spec) is dict and spec.keys() - {"origin", "requires_v2"} == _FIELDS
           and ("origin" not in spec or spec["origin"] == "github")
           and ("requires_v2" not in spec or spec["requires_v2"] is True)
           and type(spec["version"]) is int
           and spec["version"] == 2, "仅接受已登记的适配脚本，旧规则已停用")
    resolved = build_spec(spec["scripts"], spec["release"], spec["platform"], spec["algorithm"],
                          spec["archive_sha256"], spec["program_sha256"], origin=spec.get("origin", "local"))
    _check(resolved == spec and hmac.compare_digest(spec_sha256(resolved), spec_sha256(spec)),
           "适配脚本与程序、平台或算法的绑定不一致")
    return spec


def spec_sha256(spec: dict) -> str:
    encoded = json.dumps(spec, sort_keys=True, ensure_ascii=False, allow_nan=False,
                         separators=(",", ":")).encode("utf-8")
    _check(len(encoded) <= 16 * 1024, "适配描述过大")
    return hashlib.sha256(encoded).hexdigest()


def _check_extra_args(text: str, preset: str | None, pearl_k1: bool) -> None:
    # Reuse the built-in quoting, Unicode and conflict rules. Only flight
    # options can supply these tokens, never an uploaded script.
    args = parse_extra_args(text, miner_type=preset, reserved_flags=_PROTECTED_FLAGS)
    _check(len(args) <= 128, "extra_args 参数过多")
    k1 = False
    for i, token in enumerate(args):
        _check(not any(c in token for c in "\\/;$`|&<>@!^%\r\n\x00") and
               all(c.isprintable() for c in token), "extra_args 含命令、路径或控制字符")
        flag, equal, value = token.partition("=")
        if token.startswith("-") and not re.fullmatch(r"-\d+(?:\.\d+)?", token):
            _check(re.fullmatch(r"-{1,2}[A-Za-z][A-Za-z0-9_-]*", flag), "extra_args 参数名无效")
            key = flag.lstrip("-").lower().replace("_", "-")
            words = {word.rstrip("0123456789") for word in key.split("-")}
            base = key.rstrip("0123456789")
            _check(not words.intersection(_PROTECTED_WORDS)
                   and not any(f.startswith("--"+base) for f in _PROTECTED_FLAGS if f.startswith("--"))
                   and not base.startswith(("gpu-id", "gpu-device", "gpu-platform", "gpu-reset",
                                            "gpu-clock", "gpu-power", "gpu-mem", "gpu-voltage"))
                   and not any(key.startswith(word) for word in ("api", "wallet", "pool", "proxy", "http",
                       "pass", "user", "config", "logfile", "exec", "script", "worker", "tls", "ssl"))
                   and key not in {"help", "version", "h", "v", "gpu", "gpu-id", "gpus", "keepalive"},
                   "extra_args 不能覆盖受管参数或运行控制")
            if key == "pearl-k1":
                _check(flag == "--pearl-k1" and preset in (None, "srbminer") and not k1 and not pearl_k1,
                       "--pearl-k1 只能在 SRBMiner 的开关或额外参数中设置一次")
                k1 = True
                indices = value if equal else (
                    args[i+1] if i+1 < len(args) and not args[i+1].startswith("-") else None)
                _check(indices is None or re.fullmatch(r"[0-9]{1,2}(?:,[0-9]{1,2}){0,63}", indices),
                       "--pearl-k1 只支持开关或设备编号列表")
        else:
            _check(i > 0, "extra_args 须以参数名开始")
            value = token
        _check(":" not in value and ".." not in value and not value.startswith(".")
               and not re.search(r"(?i)\.(?:ps1|cmd|bat|exe|sys|sh|py|dll|so|json|conf|cfg|ini|log|txt)$", value),
               "extra_args 不能指定路径或外部文件")


# Job controls belong to the flight. The v1.0.0 script identity and its
# archive bindings stay identical for old and new Agents.
_OZ_VECTORS = {"kernel": 3, "power_save": 3, "intensity": 12}
_OZ_NUMBERS = {"max_memory": (1, 100), "stats_interval": (5, 86400),
               "hashrate_avg": (1, 86400), "max_no_acc": (1, 1440)}
_OZ_SWITCHES = ("cpu_check", "disable_pearlhash_telemetry", "xelis_solo")
_OZ_FIELDS = (*_OZ_VECTORS, *_OZ_NUMBERS, *_OZ_SWITCHES)
_OZ_FLAGS = {"--" + key.replace("_", "-"): key for key in _OZ_FIELDS}
_OZ_FLAGS["-i"] = "intensity"
_OZ_ALGORITHMS = {
    "kernel": {"pearlhash", "qhash"},
    "intensity": {"quantus", "poseidon2b"},
    "disable_pearlhash_telemetry": {"pearlhash"},
    "xelis_solo": {"xelishashv3"},
}


def _onezero_value(key: str, value: Any, algo: str | None):
    flag = "--" + key.replace("_", "-")
    if algo is not None and key in _OZ_ALGORITHMS:
        _check(algo in _OZ_ALGORITHMS[key], f"当前算法不支持 {flag}")
    if key in _OZ_SWITCHES:
        _check(type(value) is bool, f"{flag} 必须是开关")
        return value
    if key in _OZ_NUMBERS:
        low, high = _OZ_NUMBERS[key]
        _check(type(value) is int and low <= value <= high, f"{flag} 请输入 {low}–{high} 的整数")
        return value
    high = 2 if key == "kernel" and algo == "qhash" else _OZ_VECTORS[key]
    if type(value) is int:
        value = str(value)
    _check(type(value) is str and 0 < len(value) <= 256, f"{flag} 需要整数或逐卡列表")
    parts = [s.strip(" ") for s in value.split(",")]
    _check(len(parts) <= 64 and all(s == "*" or (
        re.fullmatch(r"[1-9][0-9]?", s) and int(s) <= high) for s in parts),
        f"{flag} 仅支持 1–{high} 或 *，多卡用英文逗号分隔")
    return ",".join(parts)


def onezero_options(options: dict, algorithm: str | None) -> tuple[dict, list[str]]:
    """Compile both input paths into the same closed, literal argument vector."""
    _check(isinstance(options, dict) and options.keys() <= {*_OZ_FIELDS, "extra_args"},
           "OneZeroMiner 参数未知")
    result, argv = {}, []
    seen = set()

    def add(key, value, *, from_text=False):
        flag = "--" + key.replace("_", "-")
        _check(key not in seen, f"{flag} 只能填写一次，请检查表单与额外参数")
        checked = _onezero_value(key, value, algorithm)
        if checked is False:
            return
        seen.add(key)
        if not from_text:
            result[key] = checked
        argv.append(flag)
        if checked is not True:
            argv.append(str(checked))

    for name in _OZ_FIELDS:
        if name in options:
            add(name, options[name])
    raw = options.get("extra_args", "")
    _check(type(raw) is str, "额外参数必须是文字")
    text = normalize_extra_args(raw)
    if text:
        _check(re.fullmatch(r"[A-Za-z0-9=,* \t\n-]+", text), "额外参数只支持已列出的开关和数值")
        words = iter(text.split())
        for token in words:
            flag, equal, value = token.partition("=")
            key = _OZ_FLAGS.get(flag)
            _check(key is not None, "该参数不在 OneZeroMiner 允许列表中")
            if key in _OZ_SWITCHES:
                _check(not equal, f"{flag} 是开关，无需填写值")
                add(key, True, from_text=True)
                continue
            if not equal:
                value = next(words, "")
            _check(value and not value.startswith("-"), f"{flag} 缺少有效参数值")
            if key in _OZ_NUMBERS:
                _check(re.fullmatch(r"[0-9]{1,5}", value), f"{flag} 需要正整数")
                value = int(value)
            add(key, value, from_text=True)
        result["extra_args"] = text
    return result, argv


def normalize_preset_options(options: Any, spec: dict | None = None) -> dict:
    """Validate explicit flight controls. Never materialize adapter defaults."""
    _check(isinstance(options, dict), "脚本参数必须是对象")
    if not options:
        return {}
    from .builtin import MINER_ADAPTERS
    key = None
    if spec is not None:
        validate_spec(spec)
        if spec["script_key"] == "onezerominer":
            return onezero_options(options, spec["algorithm"])[0]
        _check(spec["launch"]["format"] == "preset", "此脚本不支持预设参数")
        key = spec["launch"]["preset"]
    elif options.keys() & set(_OZ_FIELDS):
        return onezero_options(options, None)[0]
    fields = dict(_PRESET_FIELDS)
    if spec is None:
        fields["srbminer"] |= _SRB_CPU_FIELDS
    elif key == "srbminer" and spec["resource"] == "cpu":
        fields["srbminer"] = _SRB_CPU_FIELDS
    choices = [k for k, available in fields.items() if key in (None, k) and options.keys() <= available]
    _check(bool(choices), "预设参数未知或与软件不匹配")
    scalars = {o.name:o for o in MINER_ADAPTERS.require(choices[0]).options}
    result = {}
    for name, value in options.items():
        if name == "extra_args":
            _check(isinstance(value, str), "extra_args 必须是字符串")
            text = normalize_extra_args(value)
            if text:
                try:
                    _check_extra_args(text, key, options.get("pearl_k1") is True)
                except ValueError:
                    # Some explicitly allowed OneZeroMiner flags contain words
                    # reserved for the other presets. Only the initial schema
                    # pass lacks an identity. Revalidate against the actual
                    # script before either saving or launching any flight.
                    if spec is None and set(options) == {"extra_args"}:
                        return onezero_options(options, None)[0]
                    raise
                result[name] = text
        elif name == "pearl_k1":
            _check(type(value) is bool, "pearl_k1 必须是布尔值")
            result[name] = value
        else:
            _check(value is not None, "请省略未指定的预设参数")
            result[name] = validate_option_value(scalars[name], value)
    if key == "srbminer":
        if spec["algorithm"] not in ("randomx", "randomarq"):
            _check(not result.get("randomx_1gb_pages"), "此算法不支持 RandomX 1 GB 大页")
        _check(not ({"cpu_threads", "cpu_threads_reduce"} <= result.keys()), "不可同时设置线程数和线程减少量")
        args = result.get("extra_args", "")
        if result.get("pearl_k1") or any(a.partition("=")[0]=="--pearl-k1" for a in parse_extra_args(args,miner_type=key)):
            _check(spec["algorithm"]=="pearlhash", "Pearl K1 仅适用于 SRBMiner 的 pearlhash 算法")
            adapter = MINER_ADAPTERS.require(key)
            adapter.validate_execution_context("pearlhash",spec["release"],{"extra_args":"--pearl-k1"},coin="PEARL")
    if key == "pearlminer":
        entry = _PEARL_ENTRIES.get((spec["platform"], spec["executable"]))
        _check(entry is not None, "不支持的 Pearl Miner 入口")
        backend, cuda = entry
        _check(result.get("gpu_backend", "auto") in ("auto", backend)
               and result.get("cuda_variant", "auto") in ("auto", cuda),
               "Pearl Miner 的后端或 CUDA 版本与已绑定入口不匹配")
    return result


def validate_descriptor(extra: Any) -> dict:
    """Check the wire envelope independently of package metadata."""
    _check(isinstance(extra, dict) and set(extra) in (
        {"adapter", "adapter_sha256"}, {"adapter", "adapter_sha256", "preset_options"}),
           "适配版本需要完整的摘要绑定")
    spec = validate_spec(extra["adapter"])
    _check(adapter_key(spec) == spec["id"] and spec_sha256(spec) == extra["adapter_sha256"],
           "适配描述、版本身份或摘要不符")
    if "preset_options" in extra:
        options = normalize_preset_options(extra["preset_options"], spec)
        _check(options and options == extra["preset_options"], "脚本参数必须非空且规范")
    return spec


def validate_binding(extra: Any, package: Any, algorithm: Any, profile: Any) -> dict:
    spec = validate_descriptor(extra)
    platform = spec["platform"]
    expected = f"imported-{spec['id']}-{platform}-x64"
    _check(isinstance(package, dict) and package.get("id") == expected
           and package.get("managed_os_family") == platform
           and package.get("sha256") == spec["archive_sha256"]
           and package.get("version") == spec["release"]
           and package.get("archive_type") == ("zip" if platform == "windows" else "tar.gz")
           and profile == "imported-" + spec["id"] and isinstance(algorithm, str)
           and algorithm.lower() == spec["algorithm"].lower(), "矿工包、平台、算法或版本绑定不一致")
    return spec



def validate_preset_pool(spec: dict, pool_url: str, coin: str) -> None:
    """The generic imported protocol list is wider than a single launcher."""
    launch = spec["launch"]
    _check(isinstance(coin, str) and coin.upper() in spec["coins"], "币种与脚本算法不匹配")
    if spec.get("script_key") == "onezerominer":
        endpoint = parse_pool_endpoint(pool_url, ONEZERO_SCHEMES)
        _check(not endpoint.host.startswith(("-", "@")), "矿池主机无效")
        return
    if launch.get("format") != "preset":
        parse_pool_endpoint(pool_url, POOL_SCHEMES)
        return
    from .builtin import MINER_ADAPTERS
    key = launch["preset"]
    if key == "pearlminer" and spec["algorithm"] in _PF_POOLS:
        parse_pool_endpoint(pool_url, _PF_POOLS[spec["algorithm"]])
        return
    schemes = MINER_ADAPTERS.require(key).pool_schemes.intersection(POOL_SCHEMES)
    parse_pool_endpoint(pool_url, schemes)


def validate_values(wallet: str, worker: str, password: str, spec: dict) -> None:
    """These values enter a closed argument vector, never a shell or flag parser."""
    launch = spec["launch"]
    for key, value, limit in (("wallet", wallet, 256), ("worker", worker, 128),
                              ("password", password, 128)):
        _check(isinstance(value, str) and len(value) <= limit
               and (key == "password" or bool(value))
               and not value.startswith(("-", "@"))
               and all(c.isprintable() and not c.isspace() for c in value)
               and (launch["format"] == "json" or not any(q in value for q in ('"', "'"))),
               "钱包、工作机名或矿池密码含不允许的参数字符")
    _check("password" in launch["flags"] or not password, "此适配未配置密码参数，请留空")
    if launch.get("preset") == "pearlminer" and spec["algorithm"] == "proxima":
        _check(re.fullmatch(r"0x[0-9a-fA-F]{64}", wallet),
               "Proxima 需要 0x 开头、后接 64 位十六进制字符的账户 ID")

