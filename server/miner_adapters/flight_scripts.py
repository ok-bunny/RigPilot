"""Portable miner packages. Interpret a small Python subset over public context only.

No source is ever compiled to bytecode, imported, or passed to a shell. The three
functions describe a plan. Only the normal native runtime can execute that plan,
supply credentials, open files, or access a locally owned statistics listener.
"""
from __future__ import annotations

import ast
import hashlib
import io
import json
import re
import stat
import zipfile
import zlib
from functools import lru_cache

from .retired import is_retired_miner
from .validation import SUPPORTED_VERSION, THREE_PART_VERSION

MANIFEST = "h-manifest.conf"
_PHASES = {
    "h-config.py": ("configure", ("algorithm",)),
    "h-run.py": ("launch", ("platform", "release", "algorithm")),
    "h-stats.py": ("stats", ("platform", "release", "algorithm")),
}
MEMBERS = (MANIFEST, *_PHASES)
MAX_ZIP = 64 * 1024
MAX_SOURCE = 8192
MAX_FILE = 4096
_SYSTEMS = ("windows", "linux")
_RESERVED = {"srbminer", "xmrig", "pearlminer"}
_FIELDS = {"key", "name", "script_version", "handler", "algorithms"}
_VARIABLE = re.compile(r"[a-z][a-z0-9_]{0,39}")
_ALGO = re.compile(r"[a-z0-9][a-z0-9_./+-]{0,63}")

# Keep the legacy built-in editors independent of the opt-in script handlers.
# A new coin is not a general permission to pass an arbitrary miner flag.
_SCRIPT_VARIANTS = {
    "pearlminer": {
        "quantus": ("gpu", {"QTC", "QUANTUS"}, (2, 4, 7)),
        "proxima": ("gpu", {"PROX"}, (2, 4, 2)),
        "tenrai": ("gpu", {"TRAI"}, (2, 4, 10)),
    },
    "xmrig": {
        "rx/wow": ("cpu", {"WOW"}, (3, 0, 0)),
        "rx/arq": ("cpu", {"ARQ"}, (4, 3, 0)),
    },
}
_SRB_REMOVED = {
    "verushash": (3, 9, 4), "oggpow": (3, 9, 6),
    "sha3t": (3, 7, 7), "blake3_an": (3, 7, 7), "argon2id_exfer": (3, 7, 7),
}


def _native_entry(handler, algo, resource, coins):
    special = _SCRIPT_VARIANTS.get(handler, {}).get(algo)
    if special:
        _need(resource == special[0] and set(coins) <= special[1],
              "算法与设备或币种不匹配")
        return
    from .builtin import MINER_ADAPTERS
    adapter = MINER_ADAPTERS.require(handler)
    for coin in coins:
        # QTC is also used by non-Quantus wallets. Do not remap it globally.
        if handler == "srbminer" and algo == "quantus" and coin == "QTC":
            coin = "QUANTUS"
        _need(adapter.algorithm_resource(algo, coin=coin) == resource,
              "算法和 CPU/GPU 类型不匹配")
    if handler == "srbminer" and algo == "pearlhash":
        _need(set(coins) <= {"PEARL", "PRL"}, "Pearl 币种无效")


def _extended(meta):
    # Old Agents revalidate the whole ZIP, including unselected algorithms.
    # A script with one new branch therefore needs the new reader everywhere.
    handler = meta["handler"]
    return meta["key"] == "onezerominer" or any(e["name"] in _SCRIPT_VARIANTS.get(handler, {}) or
               (handler == "srbminer" and e["name"] == "quantus" and "QTC" in e["coins"])
               for e in meta["algorithms"])


def _supported(meta, platform, release, entry):
    handler, algo = meta["handler"], entry["name"]
    if meta["key"] == "onezerominer":
        return bool(THREE_PART_VERSION.fullmatch(release) and tuple(map(int, release.split("."))) >= (1, 8, 9))
    if handler == "generic":
        return True
    from .builtin import MINER_ADAPTERS
    variant = _SCRIPT_VARIANTS.get(handler, {}).get(algo)
    if variant:
        if handler == "pearlminer" and meta["entrypoints"][platform] == "miner":
            return False
        return (THREE_PART_VERSION.fullmatch(release) is not None
                and tuple(map(int, release.split("."))) >= variant[2])
    spec = MINER_ADAPTERS.require(handler).algorithm_spec(algo)
    if not spec.supports_version(release):
        return False
    if handler == "srbminer":
        if not THREE_PART_VERSION.fullmatch(release):
            return False
        version = tuple(map(int, release.split(".")))
        if spec.name == "pearlhash" and version < (3, 3, 1):
            return False
        if spec.name in _SRB_REMOVED and version >= _SRB_REMOVED[spec.name]:
            return False
    if handler == "xmrig" and spec.name == "randomx":
        return bool(THREE_PART_VERSION.fullmatch(release) and tuple(map(int, release.split("."))) >= (3, 2, 0))
    return True


def available_algorithms(meta, platform, release):
    """Filter a validated script manifest. Never infer support from a file name alone."""
    if (not isinstance(release, str) or not 4 <= len(release) <= 14
            or not SUPPORTED_VERSION.fullmatch(release) or platform not in meta["platforms"]):
        return []
    return [entry for entry in meta["algorithms"] if _supported(meta, platform, release, entry)]


def _need(ok, msg):
    if not ok:
        raise ValueError(msg)


def _encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def _sources(bundle):
    _need(type(bundle) is dict and bundle.keys() == set(MEMBERS), "请提供清单、配置、启动与统计四个文件")
    total = 0
    for name in MEMBERS:
        text = bundle[name]
        _need(type(text) is str and 0 < len(text) <= MAX_FILE, "脚本内容为空或过大")
        size = len(text.encode("utf-8"))
        total += size
        _need(size <= MAX_FILE and total <= MAX_SOURCE, "单文件最多 4 KiB，合计最多 8 KiB")
        _need(all(c.isprintable() or c in "\r\n\t" for c in text), "文件含控制字符")
    return tuple(bundle[k] for k in MEMBERS)


def read_bundle(raw: bytes) -> dict[str, str]:
    """Read without extraction. Validate the complete archive before returning."""
    _need(type(raw) is bytes and 0 < len(raw) <= MAX_ZIP and raw.startswith(b"PK\x03\x04"),
          "请选择不超过 64 KiB 的适配脚本 ZIP")
    data = {}
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            members = archive.infolist()
            _need(len(members) == len(MEMBERS) and not archive.comment, "压缩包根目录应只有四个适配文件")
            total = 0
            for f in members:
                _need(f.orig_filename == f.filename and f.filename in MEMBERS and f.filename not in data,
                      "文件名错误、重复或包含路径")
                mode = f.external_attr >> 16
                _need(stat.S_IFMT(mode) in (0, stat.S_IFREG) and not f.flag_bits & 1
                      and f.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                      and not (f.external_attr & 0x10), "不支持链接、加密或特殊文件")
                total += f.file_size
                _need(0 < f.file_size <= MAX_FILE and total <= MAX_SOURCE, "解压大小超过限制")
                with archive.open(f) as stream:
                    blob = stream.read(MAX_FILE + 1)
                    _need(len(blob) == f.file_size, "文件长度不符")
                data[f.filename] = blob.decode("utf-8-sig")
    except (zipfile.BadZipFile, RuntimeError, zlib.error, OSError, EOFError, UnicodeError,
            OverflowError, NotImplementedError) as exc:
        raise ValueError("适配脚本 ZIP 无效") from exc
    script_meta(data)
    return data


def _manifest(text):
    values = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", ";")):
            continue
        if not values and line == "[miner]":
            values["section"] = True
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        _need(values and sep and value and key in _FIELDS.union(_SYSTEMS) and key not in values,
              "脚本清单存在未知、缺失或重复字段")
        values[key] = value
    _need(_FIELDS <= values.keys(), "缺少 [miner] 清单字段")
    key, name, handler = (values[k] for k in ("key", "name", "handler"))
    _need(re.fullmatch("[a-z][a-z0-9_-]{0,47}", key) and THREE_PART_VERSION.fullmatch(values["script_version"]),
          "脚本标识或脚本版本格式无效")
    _need(0 < len(name) <= 80 and name.isprintable() and not is_retired_miner(key)
          and not is_retired_miner(name) and not is_retired_miner(re.split(r"[\s._-]", name, 1)[0]),
          "软件名称无效或已停用")
    entrypoints = {s: values[s] for s in _SYSTEMS if s in values}
    # Only admit the new script identity. Never restore the legacy built-in
    # aliases or accept an unrelated generic script pointing at this binary.
    if any(v.casefold().startswith("onezero") for v in (key, name, *entrypoints.values())):
        _need(key == "onezerominer" and name == "OneZeroMiner" and handler == "generic"
              and all(v == ("onezerominer.exe" if s == "windows" else "onezerominer")
                      for s, v in entrypoints.items()), "OneZeroMiner 脚本标识或入口不匹配")
    _need(entrypoints and handler in _RESERVED | {"generic"}, "未指定平台或启动方式")
    from .builtin import MINER_ADAPTERS
    from .imported import validate_executable
    if handler == "generic":
        _need(key not in _RESERVED and not any(
            name.casefold() == MINER_ADAPTERS.require(k).display_name.casefold() for k in _RESERVED
        ), "通用脚本不可冒用原生软件名称")
    else:
        adapter = MINER_ADAPTERS.require(handler)
        _need(key == handler and name == adapter.display_name, "脚本标识与原生软件名称不匹配")
    for system, executable in entrypoints.items():
        validate_executable(executable, system)
        if handler != "generic":
            _need(executable in adapter.executable_candidates(system), "程序入口与平台不匹配")
        else:
            _need(not any(executable.lower() in {f.lower() for f in MINER_ADAPTERS.require(k).executable_candidates(system)}
                          for k in _RESERVED), "已知原生程序需要专用启动方式")
    names = [k.strip() for k in values["algorithms"].split(",")]
    _need(1 <= len(names) <= 16 and len(names) == len(set(names))
          and all(_ALGO.fullmatch(k) for k in names), "算法清单为空、格式错误或重复")
    return dict(key=key, name=name, handler=handler, script_version=values["script_version"],
                entrypoints=entrypoints, platforms=list(entrypoints)), names


def _literal(node, names, depth=0):
    _need(depth <= 12, "脚本表达式嵌套过深")
    if isinstance(node, ast.Constant):
        value = node.value
        _need((type(value) is str and len(value) <= 256 and value.isprintable()) or
              (type(value) is int and 0 <= value <= 1000000) or type(value) is bool,
              "脚本仅支持短字符串、布尔值和有限的非负整数")
    elif isinstance(node, ast.Name):
        _need(node.id in names, "脚本引用了未知变量")
    elif isinstance(node, ast.List):
        _need(len(node.elts) <= 32, "列表超过长度限制")
        for child in node.elts:
            _literal(child, names, depth + 1)
    elif isinstance(node, ast.Dict):
        _need(len(node.keys) <= 32, "字典超过长度限制")
        for key, value in zip(node.keys, node.values):
            _need((key is None and isinstance(value, ast.Name))
                  or (isinstance(key, ast.Constant) and type(key.value) is str
                      and key.value.isprintable() and 0 < len(key.value) <= 64), "脚本字典键无效")
            _literal(value, names, depth + 1)
    else:
        raise ValueError("脚本仅支持字面量、变量、赋值和条件返回")


def _verify_block(statements, scope, args, depth=0):
    _need(depth <= 5, "脚本条件嵌套过深")
    scope = set(scope)
    returned = False
    for statement in statements:
        _need(not returned, "返回语句后不能继续执行")
        if isinstance(statement, ast.Return):
            _literal(statement.value, scope)
            returned = True
        elif isinstance(statement, ast.Assign):
            _need(len(statement.targets) == 1 and isinstance(statement.targets[0], ast.Name),
                  "脚本赋值仅支持局部变量")
            name = statement.targets[0].id
            _need(_VARIABLE.fullmatch(name) and name not in args, "不允许修改输入或保留字段")
            _literal(statement.value, scope)
            scope.add(name)
        elif isinstance(statement, ast.If):
            cond = statement.test
            _need(isinstance(cond, ast.Compare) and len(cond.ops) == 1
                  and isinstance(cond.ops[0], (ast.Eq, ast.NotEq)) and isinstance(cond.left, ast.Name)
                  and cond.left.id in args and isinstance(cond.comparators[0], ast.Constant)
                  and type(cond.comparators[0].value) is str and 0 < len(cond.comparators[0].value) <= 64,
                  "脚本条件只允许对输入字段进行字符串相等或不等判断")
            yes = _verify_block(statement.body, scope, args, depth + 1)
            no = _verify_block(statement.orelse, scope, args, depth + 1)
            returned = yes and no
        else:
            raise ValueError("适配脚本不允许调用、导入或执行系统操作")
    return returned


@lru_cache(maxsize=128)
def _parse(filename, text):
    try:
        module = ast.parse(text, filename=filename, mode="exec")
    except (SyntaxError, ValueError, RecursionError, OverflowError, MemoryError):
        raise ValueError("脚本语法无效") from None
    _need(len(module.body) == 1 and isinstance(module.body[0], ast.FunctionDef)
          and sum(1 for _ in ast.walk(module)) <= 256, "脚本必须只有一个受限函数")
    func = module.body[0]
    name, args = _PHASES[filename]
    sig = func.args
    _need(func.name == name and tuple(a.arg for a in sig.args) == args
          and not any(a.annotation for a in sig.args)
          and not (sig.posonlyargs or sig.defaults or sig.kwonlyargs or sig.vararg or sig.kwarg
                   or func.decorator_list or func.returns or getattr(func, "type_params", [])),
          "适配脚本函数签名无效")
    _need(_verify_block(func.body, args, args), "脚本未覆盖所有返回路径")
    return func.body


def _bound(value):
    stack = [(value, 0)]
    remaining = 512
    while stack:
        item, depth = stack.pop()
        remaining -= len(item) // 16 + 1 if isinstance(item, str) else 1
        _need(remaining >= 0 and depth <= 12, "脚本结果过大")
        if type(item) in (list, dict):
            _need(len(item) <= 32, "脚本集合过大")
            children = item.values() if type(item) is dict else item
            stack.extend((v, depth + 1) for v in children)
    _need(len(_encoded(value)) <= MAX_FILE, "脚本输出过大")
    return value


def _evaluate(node, scope):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        return scope[node.id]
    if isinstance(node, ast.List):
        return [_evaluate(v, scope) for v in node.elts]
    if isinstance(node, ast.Dict):
        obj = {}
        for key, value in zip(node.keys, node.values):
            item = _evaluate(value, scope)
            added = item if key is None else {key.value: item}
            _need(type(added) is dict and obj.keys().isdisjoint(added), "脚本结果含重复键或错误展开")
            obj.update(added)
            _need(len(obj) <= 32, "脚本字典过大")
        return obj
    raise ValueError("不支持的表达式")


def _run(statements, scope):
    for stmt in statements:
        if isinstance(stmt, ast.Return):
            return _bound(_evaluate(stmt.value, scope))
        if isinstance(stmt, ast.Assign):
            scope[stmt.targets[0].id] = _bound(_evaluate(stmt.value, scope))
        elif isinstance(stmt, ast.If):
            cond = stmt.test
            same = scope[cond.left.id] == cond.comparators[0].value
            branch = stmt.body if same == isinstance(cond.ops[0], ast.Eq) else stmt.orelse
            result = _run(branch, scope)
            if result is not None:
                return result
        else:
            raise ValueError("脚本语句无效")
    return None


def _phase(bundle, filename, **context):
    result = _run(_parse(filename, bundle[filename]), context)
    _need(type(result) is dict, "脚本必须返回字典")
    return result


def _plan(meta, bundle, entry, platform, release):
    from .imported import validate_launch, validate_telemetry
    kwargs = dict(platform=platform, release=release, algorithm=entry["name"])
    launch = _phase(bundle, "h-run.py", **kwargs)
    telemetry = validate_telemetry(_phase(bundle, "h-stats.py", **kwargs))
    validate_launch(launch, telemetry["kind"])
    bus_rates = telemetry["profile"].get("devices", {}).get("kind") == "bus_rates"
    _need(bus_rates == (meta["key"] == "onezerominer"), "统计格式与程序入口不匹配")
    if meta["key"] == "onezerominer":
        _need(entry["resource"] == "gpu" and telemetry["path"] == "/"
              and launch == {"format": "argv", "flags": {
                  "algorithm": "--algo", "pool": "--pool", "user": "--wallet",
                  "password": "--pass", "worker": "--worker", "api": "--api-port"}},
              "OneZeroMiner 需要独立的 GPU 单挖参数和本机统计接口")
    handler = meta["handler"]
    if handler == "generic":
        _need(launch["format"] in ("argv", "json") and telemetry["kind"] != "pearl_log",
              "通用脚本不能选择受信原生程序")
        if len(meta["algorithms"]) > 1:
            _need("algorithm" in launch["flags"], "多算法启动必须传递算法")
    else:
        _need(launch["format"] == "preset" and launch["preset"] == handler, "脚本与原生程序不匹配")
        if handler == "srbminer":
            _need(telemetry["path"] == "/", "SRBMiner 统计仅允许本机固定路径")
    fixed = telemetry["profile"].get("algorithm")
    _need(fixed is None or fixed.lower() == entry["name"], "采样算法与配置不一致")
    return launch, telemetry


@lru_cache(maxsize=96)
def _metadata(sources):
    # Cache only immutable text, keyed by all four files. Each caller gets its
    # own parsed copy, so a projected response cannot alter a later binding.
    bundle = dict(zip(MEMBERS, sources))
    meta, names = _manifest(bundle[MANIFEST])
    entries = []
    for algo in names:
        config = _phase(bundle, "h-config.py", algorithm=algo)
        coins, resource = config.get("coins"), config.get("resource")
        _need(set(config) == {"resource", "coins"} and resource in ("cpu", "gpu")
              and type(coins) is list and 0 < len(coins) <= 16
              and all(type(v) is str and re.fullmatch(r"[A-Z0-9][A-Z0-9._-]{0,19}", v) for v in coins)
              and len(set(coins)) == len(coins), "脚本币种或设备类型无效")
        handler = meta["handler"]
        if handler != "generic":
            _native_entry(handler, algo, resource, coins)
        entries.append(dict(name=algo, **config))
    meta.update(algorithms=entries, script_sha256=hashlib.sha256(_encoded(bundle)).hexdigest())
    for entry in entries:
        for os_name in meta["platforms"]:
            _plan(meta, bundle, entry, os_name, "1.0.0")
    return _encoded(meta)


def script_meta(bundle: dict[str, str]) -> dict:
    try:
        return json.loads(_metadata(_sources(bundle)))
    except (KeyError, TypeError, OverflowError, RecursionError):
        raise ValueError("适配脚本的程序、算法或统计定义无效") from None


def preview_spec(bundle, release, platform, algorithm, *, origin="local"):
    """Resolve editor metadata without fabricating a package or executable digest."""
    from .imported import adapter_key
    try:
        meta = script_meta(bundle)
        _need(type(release) is str and 4 <= len(release) <= 14 and SUPPORTED_VERSION.fullmatch(release)
              and platform in meta["platforms"], "软件版本或平台无效")
        _need(origin == "local" or (origin == "github" and meta["handler"] in _RESERVED
              and THREE_PART_VERSION.fullmatch(release)), "脚本来源与版本不匹配")
        entry = next((row for row in meta["algorithms"] if row["name"] == algorithm), None)
        _need(entry is not None, "脚本未声明此算法")
        _need(_supported(meta, platform, release, entry), "所选版本或平台不支持此算法")
        launch, telemetry = _plan(meta, bundle, entry, platform, release)
        spec = dict(version=2, script_key=meta["key"], script_version=meta["script_version"],
                    script_sha256=meta["script_sha256"],
                    name=meta["name"], release=release, platform=platform,
                    executable=meta["entrypoints"][platform], resource=entry["resource"],
                    coins=entry["coins"], algorithm=algorithm, launch=launch, telemetry=telemetry)
        if origin == "github":
            spec["origin"] = origin
        if origin == "github" or _extended(meta):
            spec["requires_v2"] = True
        spec["id"] = adapter_key(spec)
        return spec
    except (TypeError, KeyError, OverflowError, RecursionError, UnicodeError):
        raise ValueError("软件包无法绑定到适配脚本") from None


def build_spec(bundle, release, platform, algorithm, archive_sha256, program_sha256, *, origin="local"):
    """Bind a plan only after both the archive and native binary are verified."""
    _need(all(type(h) is str and re.fullmatch("[0-9a-f]{64}", h)
              for h in (archive_sha256, program_sha256)), "缺少原包或可执行文件摘要")
    spec = preview_spec(bundle, release, platform, algorithm, origin=origin)
    spec.update(scripts=dict(bundle), archive_sha256=archive_sha256, program_sha256=program_sha256)
    _need(len(_encoded(spec)) <= 16 * 1024, "脚本和绑定超过 16 KiB 限制")
    return spec
