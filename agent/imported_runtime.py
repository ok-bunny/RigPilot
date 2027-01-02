"""Native runtime for controller-hosted, immutable imported miner versions."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import stat
from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

from server.miner_adapters.imported import (
    PKG_ID, POOL_SCHEMES, normalize_preset_options, validate_binary_header, validate_binding, validate_executable,
    onezero_options, requires_v2, validate_preset_pool, validate_values, validate_srb_script_pair,
    validate_srb_script_independent,
)
from server.miner_adapters.validation import parse_extra_args, parse_pool_endpoint

from . import version
from .fsutil import is_link_or_reparse
from .miner_packages import (
    _same_opened_file, _verified_file_identity, _verify_installed_package,
    installed_controller_package_path,
)
from .miner_runtime_handlers import MinerRuntimePreparation, MinerRuntimePrepareContext

_ID = re.compile(r"[a-f0-9]{64}")


def _require(ok, reason="imported miner identity is not verified"):
    if not ok:
        raise ValueError(reason)


def _regular(path: Path):
    info = path.lstat()
    _require(stat.S_ISREG(info.st_mode) and not is_link_or_reparse(info) and info.st_nlink == 1)
    return info


@lru_cache(maxsize=64)
def _image_digest(path: Path, identity: tuple, system: str) -> str:
    acc = hashlib.sha256()
    original = _regular(path)
    _require(_verified_file_identity(original) == identity)
    with path.open("rb") as reader:
        # NTFS path stat and handle stat can use different timestamps after
        # extraction. Bind the open handle to the path by stable identity,
        # compare timestamps like-for-like and hash the actual open bytes.
        opened = os.fstat(reader.fileno())
        _require(_same_opened_file(original, opened))
        first = reader.read(65536)
        validate_binary_header(first, system)
        acc.update(first)
        for chunk in iter(lambda: reader.read(1048576), b""):
            acc.update(chunk)
        _require(_verified_file_identity(opened) == _verified_file_identity(os.fstat(reader.fileno())))
        _require(_verified_file_identity(_regular(path)) == identity)
    return acc.hexdigest()


def _verified_image(path, root, platform, digest, runtime=None):
    from .native_miner_runtime import NATIVE_SRB_RUNTIME_DIRECTORY, _control

    _require(path.is_absolute() and path.resolve(strict=True) == path)
    validate_executable(path.name, platform)
    relative = path.relative_to(root)
    copied = relative.parts[:1] == (NATIVE_SRB_RUNTIME_DIRECTORY,)
    _require(2 <= len(relative.parts) <= (69 if copied else 66))
    for sub in (root, *list(path.parents)[:len(relative.parts)-1]):
        info = sub.lstat()
        _require(not is_link_or_reparse(info) and stat.S_ISDIR(info.st_mode))
    slot = root / relative.parts[0]
    if copied:
        # The per-launch SRB copy has its own ownership record, never a
        # user-editable package marker. Verify both binaries and the source.
        parts = relative.parts
        _require(runtime is not None and len(parts) >= 5 and parts[1] in {"single", "primary", "secondary"}
                 and (parts[1] == "single" or runtime.name == parts[1])
                 and re.fullmatch(r"generation-[0-9a-f]{32}", parts[2]) and parts[3] == "bundle"
                 and path.name == ("SRBMiner-MULTI.exe" if platform == "windows" else "SRBMiner-MULTI"))
        try:
            control = _control(slot / parts[1] / parts[2], parts[1], runtime.resolve(strict=True), root)
        except RuntimeError as exc:
            raise ValueError("invalid imported runtime control record") from exc
        slot = Path(control["source"])
        _require(slot.parent == root and control.get("generation") == parts[2])
        original = slot.joinpath(*parts[4:])
        _require(_verified_image(original, root, platform, digest) == slot)
    marker = slot / ".rigpilot-package.json"
    _require(_regular(marker).st_size <= 65536)
    data = json.loads(marker.read_bytes())
    _require(isinstance(data, dict) and isinstance(data.get("id"), str)
             and PKG_ID.fullmatch(data["id"]) and data["id"].endswith("-"+platform+"-x64")
             and data.get("managed_os_family") == platform
             and isinstance(data.get("verified_archive_sha256_v1"), str)
             and _ID.fullmatch(data["verified_archive_sha256_v1"]))
    _require(hmac.compare_digest(_image_digest(path, _verified_file_identity(_regular(path)), platform), digest))
    if copied:
        _require(control["source_archive_sha256"] == data["verified_archive_sha256_v1"]
                 and all(control[k] == data.get(k) for k in ("tree_sha256", "file_count", "extracted_bytes")))
    return slot


def verify_record(record: Mapping[str, Any], packages_root: Path, *, runtime: Path | None = None) -> Path:
    """An argv match alone does not prove a PID belongs to an imported binary."""
    _require(record.get("version") == 8 and record.get("miner_type") == "imported"
             and isinstance(record.get("executable"), str) and packages_root is not None)
    for key in ("adapter_sha256", "program_sha256", "argv_sha256", "dual_flight_sha256"):
        if key == "dual_flight_sha256" and key not in record:
            continue
        _require(isinstance(record.get(key), str) and _ID.fullmatch(record[key]))
    path = Path(record["executable"])
    _verified_image(path, Path(packages_root).resolve(strict=True),
                    "windows" if os.name == "nt" else "linux", record["program_sha256"], runtime)
    return path


def check_script_support(spec: dict) -> None:
    """Check before a package request and again when replaying a saved flight."""
    if requires_v2(spec):
        running = re.fullmatch(r"([0-9]{1,4})\.([0-9]{1,4})\.([0-9]{1,4})", version.__version__)
        _require(running and tuple(map(int, running.groups())) >= (0, 9, 7),
                 "this flight script requires Agent 0.9.7 or later")


def checked_spec(leg: Mapping[str, Any], system: str, *, selected_gpu: bool = False) -> dict:
    spec = validate_binding(leg.get("extra_config"), leg.get("miner_package"),
                            leg.get("algorithm"), leg.get("miner_profile"))
    check_script_support(spec)
    indices = leg.get("device_indices")
    _require(leg.get("miner_type") == "imported" and system.lower() == spec["platform"]
             and leg.get("execution_mode", "native") == "native"
             and (indices == [] or (selected_gpu and preset(spec) == "srbminer"
                  and spec["resource"] == "gpu" and isinstance(indices, list) and len(indices) <= 32
                  and all(type(i) is int and 0 <= i < 32 for i in indices)
                  and len(set(indices)) == len(indices))),
             "imported package platform or execution mode mismatch")
    coin = leg.get("coin")
    _require(isinstance(coin, str) and coin.upper() in spec["coins"], "unsupported coin for flight script")
    validate_preset_pool(spec, leg.get("pool_url"), coin)
    return spec


def dual_flight_digest(document: Mapping[str, Any]) -> str:
    """Bind both role descriptors and their pool assignments to this one launch."""
    selected = {k: document[k] for k in ("worker_name", "primary", "secondary")}
    return hashlib.sha256(json.dumps(selected, sort_keys=True, ensure_ascii=False,
                                     allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def checked_flight(document: Mapping[str, Any], system: str, *, detached: bool = False) -> dict:
    """Check both roles before downloads and again on replay, before splitting jobs."""
    from .managed_miners import MINER_ADAPTERS, leg_effective_resource

    mode = document.get("secondary_mode", "integrated")
    primary, second = document["primary"], document.get("secondary")
    _require(mode in ("integrated", "independent") and document.get("gpu_oc") is None
             and not document.get("_reset_srb_gpu_oc"), "invalid script mode or CLI OC")
    spec = checked_spec(primary, system, selected_gpu=detached or mode == "independent")
    if second is None:
        _require(mode == "integrated")
        return spec
    running = re.fullmatch(r"(\d{1,4})\.(\d{1,4})\.(\d{1,4})", version.__version__)
    _require(running and tuple(map(int, running.groups())) >= (0, 9, 8),
             "SRBMiner script dual mining requires Agent 0.9.8 or later")
    _require(not detached and isinstance(second, dict)
             and second.get("execution_mode", "native") == "native", "invalid script secondary mode")
    validate_values(primary["wallet_address"], document["worker_name"], primary["pool_password"], spec)
    other = None
    if second.get("miner_type") == "imported":
        other = checked_spec(second, system, selected_gpu=mode == "independent")
        validate_values(second["wallet_address"], document["worker_name"], second["pool_password"], other)
    if mode == "integrated":
        _require(other is not None, "integrated SRBMiner requires two script bindings")
        validate_srb_script_pair(spec, other)
        _require(primary["miner_package"].get("installed_path") == second["miner_package"].get("installed_path"),
                 "integrated script roles must share one installed package")
    else:
        if other is None:
            _require(second.get("miner_type") in MINER_ADAPTERS.miner_types,
                     "independent script secondary must be managed")
        resource = other["resource"] if other else leg_effective_resource(second)
        if spec["resource"] == resource == "gpu" and other is None:
            _require(second["miner_type"] == "srbminer", "independent GPUs require SRBMiner selectors")
        validate_srb_script_independent(spec, other, resource, primary["device_indices"], second["device_indices"])
    return spec


def verify_launch(document, package_root, config, system, *, detached=False):
    _require(document.get("secondary_mode", "integrated") == "integrated")
    leg = document["primary"]
    spec = checked_flight(document, system, detached=detached)
    pack = leg["miner_package"]
    _require(config.managed_mining_enabled and config.allow_miner_downloads)
    for role in ("primary", "secondary"):
        if document.get(role) is not None:
            package = document[role]["miner_package"]
            _require(installed_controller_package_path(package["download_url"], config, package["id"]),
                     "invalid installed script package reference")
    _verify_installed_package(package_root, pack, int(config.miner_download_max_mb * 1024 * 1024))
    return spec


def verify_entry(path: Path, root: Path, spec: dict, *, runtime: Path | None = None) -> None:
    _require(path.name == spec["executable"] and
             _verified_image(path, root.parent, spec["platform"], spec["program_sha256"], runtime) == root,
             "imported entry does not match the approved package")


def preset(spec: dict | None) -> str | None:
    if spec and spec["launch"]["format"] == "preset":
        return spec["launch"]["preset"]
    return None


def uses_srb_copy(leg: Any) -> bool:
    """Select the cache lock before launch. The full descriptor is verified under it."""
    if not isinstance(leg, Mapping) or leg.get("execution_mode", "native") != "native":
        return False
    if leg.get("miner_type") == "srbminer":
        return True
    extra = leg.get("extra_config")
    spec = extra.get("adapter") if isinstance(extra, Mapping) else None
    launch = spec.get("launch") if isinstance(spec, Mapping) else None
    return (leg.get("miner_type") == "imported" and isinstance(launch, Mapping)
            and launch.get("format") == "preset" and launch.get("preset") == "srbminer")


def _preset_leg(source: Mapping[str, Any], worker: str, spec: dict) -> dict:
    key = preset(spec)
    validate_values(source["wallet_address"], worker, source.get("pool_password", ""), spec)
    primary = {field: source[field] for field in ("pool_url", "wallet_address", "miner_package")}
    options = normalize_preset_options(source["extra_config"].get("preset_options", {}), spec)
    options.pop("pearl_k1", None)
    if key == "srbminer":
        options["resource_kind"] = spec["resource"]
    coin = str(source["coin"]).upper()
    if key == "srbminer" and spec["algorithm"] == "quantus" and coin == "QTC":
        coin = "QUANTUS"
    primary.update(miner_type=key, algorithm=spec["algorithm"], device_indices=list(source["device_indices"]), extra_config=options,
                   coin="PEARL" if coin == "PRL" else coin, pool_password=source.get("pool_password", ""))
    return primary


def _preset_document(document: Mapping[str, Any], spec: dict) -> dict:
    """Project checked roles into the trusted native builder, keeping the original sheet intact."""
    _require(preset(spec) in ("srbminer", "xmrig", "pearlminer")
             and document.get("gpu_oc") is None and not document.get("_reset_srb_gpu_oc"))
    worker = document["worker_name"]
    primary = _preset_leg(document["primary"], worker, spec)
    secondary = None
    if document.get("secondary") is not None:
        _require(document.get("secondary_mode", "integrated") == "integrated")
        checked_flight(document, spec["platform"])
        other = document["secondary"]
        secondary = _preset_leg(other, worker, other["extra_config"]["adapter"])
        if any(leg["extra_config"].get("extended_log") for leg in (primary, secondary)):
            # This switch is process-wide. The native builder reads it from
            # the CPU leg when present, otherwise from the first GPU.
            owner = secondary if secondary["extra_config"]["resource_kind"] == "cpu" else primary
            owner["extra_config"]["extended_log"] = True
    return {"worker_name": worker, "primary": primary, "secondary": secondary, "gpu_oc": None}


def _pf_script_argv(executable, document, spec):
    """Use the same checked argv to launch and to verify a Linux process with erased args."""
    from .managed_miners import build_pearlminer_argv

    algorithm = spec["algorithm"]
    if algorithm == "pearlhash":
        return build_pearlminer_argv(executable, document)
    primary = document["primary"]
    _require(requires_v2(spec) and spec["resource"] == "gpu"
             and algorithm in {"quantus", "proxima", "tenrai"}
             and primary["coin"] in spec["coins"] and primary["algorithm"] == algorithm
             and not primary["pool_password"] and not primary["device_indices"],
             "unsupported PF Miner flight")
    validate_preset_pool(spec, primary["pool_url"], primary["coin"])
    endpoint = parse_pool_endpoint(primary["pool_url"], POOL_SCHEMES)
    if endpoint.scheme == "pearl":
        host = f"[{endpoint.host}]" if ":" in endpoint.host else endpoint.host
        proxy = f"{host}:{endpoint.port}"
    else:
        # An explicitly requested Stratum/TLS mode must never become a bare endpoint.
        proxy = endpoint.url
    _require(not proxy.startswith("-") and "," not in proxy and ";" not in proxy,
             "expected one PF Miner pool")
    argv = [str(executable), "--algorithm", algorithm, "--proxy", proxy,
            "--address", primary["wallet_address"], "--worker", document["worker_name"], "-gpu"]
    argv.extend(parse_extra_args(primary["extra_config"].get("extra_args", ""), miner_type="pearlminer"))
    return argv


def _prepare_preset(context, spec):
    from .managed_miners import _prepare_srbminer_runtime, _prepare_xmrig_runtime

    document = _preset_document(context.document, spec)
    prepared = replace(context, document=document, primary=document["primary"])
    key = preset(spec)
    if key == "pearlminer":
        return MinerRuntimePreparation(argv=_pf_script_argv(context.executable, document, spec), gpu_mapping=[])
    if key == "xmrig":
        if spec["algorithm"] in ("rx/wow", "rx/arq"):
            _require(requires_v2(spec) and spec["resource"] == "cpu")
            return _prepare_xmrig_runtime(prepared, script_variant=spec["algorithm"])
        return _prepare_xmrig_runtime(prepared)
    _require(key == "srbminer")
    plan = _prepare_srbminer_runtime(prepared)
    # Keep the generated switch out of the editable text field's byte budget.
    if any(leg and leg["algorithm"] == "pearlhash"
           and leg["extra_config"].get("preset_options", {}).get("pearl_k1") is True
           for leg in (context.primary, context.document.get("secondary"))):
        return replace(plan, argv=[*plan.argv, "--pearl-k1"])
    return plan


def reset_program_log(runtime: Path) -> None:
    """Start a fresh fixed log after the prior owner has exited.

    Do not truncate before binding the opened handle to a private regular file.
    """
    path = runtime / "imported.log"
    try:
        info = _regular(path)
    except FileNotFoundError:
        with path.open("xb"):
            return
    with path.open("r+b") as stream:
        _require(_same_opened_file(info, os.fstat(stream.fileno())))
        _require(_verified_file_identity(info) == _verified_file_identity(_regular(path)))
        stream.truncate(0)


def retired_identity_matches(sheet, record, packages_root, runtime) -> bool:
    """Identify a verified prior run without granting it an execution or stats route."""
    try:
        primary = sheet["primary"]
        extra = primary["extra_config"]
        spec = extra["adapter"]
        if type(spec.get("version")) is not int or spec["version"] != 1:
            return False
        package = primary["miner_package"]
        family = "windows" if os.name == "nt" else "linux"
        path = Path(record["executable"])
        _require(primary.get("miner_type") == record["miner_type"] == "imported" and record["version"] == 8
                 and sheet["flight_sheet_id"] == record["flight_sheet_id"]
                 and primary.get("execution_mode", "native") == "native" and primary.get("device_indices") == []
                 and sheet.get("gpu_oc") is None and sheet.get("secondary") is None
                 and set(extra) in ({"adapter", "adapter_sha256"}, {"adapter", "adapter_sha256", "preset_options"})
                 and spec["platform"] == family and spec["executable"] == path.name
                 and spec["algorithm"].lower() == primary["algorithm"].lower()
                 and spec["program_sha256"] == record["program_sha256"])
        digest = hashlib.sha256(json.dumps(spec, sort_keys=True, ensure_ascii=False, allow_nan=False,
                                          separators=(",", ":")).encode("utf-8")).hexdigest()
        _require(digest == extra["adapter_sha256"] == record["adapter_sha256"])
        slot = _verified_image(path, packages_root.resolve(strict=True), family, spec["program_sha256"], runtime)
        marker = json.loads((slot / ".rigpilot-package.json").read_bytes())
        return (package["id"] == marker["id"] == f"imported-{spec['id']}-{family}-x64"
                and primary["miner_profile"] == "imported-" + spec["id"]
                and package["version"] == spec["release"] and package["managed_os_family"] == family
                and package["sha256"] == marker["verified_archive_sha256_v1"] == spec["archive_sha256"]
                and Path(package["installed_path"]) == slot)
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError):
        return False


def _legacy_pearl_fingerprint(sheet, record, path, packages_root, runtime) -> str:
    """Rebuild only the hash required to stop an old Linux Pearl process with erased argv."""
    from .managed_miners import build_pearlminer_argv
    from .process_identity import managed_argv_fingerprint

    _require(retired_identity_matches(sheet, record, packages_root, runtime))
    primary = sheet["primary"]
    extra = primary["extra_config"]
    spec = extra["adapter"]
    _require(spec["name"] == "Pearl Miner" and spec["platform"] == "linux"
             and spec["algorithm"] == "pearlhash" and spec["resource"] == "gpu"
             and spec["launch"] == {"format":"preset", "preset":"pearlminer", "flags":{}}
             and path.name in ("miner", "miner-cuda12", "miner-cuda13")
             and primary["coin"].upper() in ("PEARL", "PRL") and not primary.get("pool_password"))
    options = extra.get("preset_options", {})
    _require(isinstance(options, dict) and options.keys() <= {"gpu_backend", "cuda_variant", "extra_args"})
    # This comparison uses the historical built-in argument builder, with no
    # subprocess, network or script processing, even for newly uploaded data.
    leg = dict(primary, miner_type="pearlminer", coin="PEARL", extra_config=options)
    leg.pop("worker_name", None)
    args = build_pearlminer_argv(path, {"worker_name":sheet["worker_name"], "primary":leg})
    return managed_argv_fingerprint(args, executable=path)


def scrubbed_pearl_matches(config, process, record, path: Path) -> bool:
    """Require the exact launched, still mapped Linux Pearl binary and launch digest.

    The original argv is never saved in the process record. The protected
    pending document may be the only one available during startup readiness.
    This exception is unavailable to the general process replacement scan.
    """
    from .imported_telemetry import bound_spec
    from .managed_miners import _snapshot_private_json
    from .process_identity import managed_argv_fingerprint

    pid = record.get("pid")
    if type(pid) is not int or pid <= 0 or record.get("version") != 8:
        return False
    runtime, flight = config.managed_miner_runtime_dir, config.flight_sheet_file
    if not runtime or not flight or not config.miner_packages_dir:
        return False
    try:
        image = Path("/proc") / str(pid) / "exe"
        original = _regular(path)
        if (process.pid != pid or process.create_time() != record["create_time"]
                or process.exe() != str(path) or record["executable"] != str(path)
                or not os.path.samestat(original, image.stat())
                or _snapshot_private_json(runtime / "managed-miner-process.json", "import record") != record):
            return False
        for candidate in (flight, flight.with_name(f".{flight.name}.pending")):
            sheet = _snapshot_private_json(candidate, "import flight")
            if not sheet or sheet.get("flight_sheet_id") != record.get("flight_sheet_id"):
                continue
            extra = (sheet.get("primary") or {}).get("extra_config")
            if not isinstance(extra, dict) or extra.get("adapter_sha256") != record["adapter_sha256"]:
                continue
            if extra["adapter"].get("version") == 1:
                expected = _legacy_pearl_fingerprint(sheet, record, path, config.miner_packages_dir, runtime)
            else:
                spec = bound_spec(sheet, record, "Linux", config.miner_packages_dir, runtime=runtime)
                if preset(spec) != "pearlminer":
                    return False
                argv = _pf_script_argv(path, _preset_document(sheet, spec), spec)
                expected = managed_argv_fingerprint(argv, executable=path)
            if hmac.compare_digest(expected, record["argv_sha256"]):
                return (os.path.samestat(original, image.stat())
                        and _verified_file_identity(original) == _verified_file_identity(_regular(path))
                        and process.is_running() and process.create_time() == record["create_time"])
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError):
        return False
    return False


def prepare(context: MinerRuntimePrepareContext) -> MinerRuntimePreparation:
    """Map typed fields only, with an Agent-allocated loopback API endpoint."""
    from .managed_miners import _write_private_json
    leg = context.primary
    spec = checked_spec(leg, context.system_name, selected_gpu=True)
    _require(context.wsl_runtime is None and context.execution_mode == "native")
    _require(type(context.api_port) is int and 1024 <= context.api_port <= 65535)
    if preset(spec):
        return _prepare_preset(context, spec)
    launch = spec["launch"]
    flags = launch["flags"]
    endpoint = parse_pool_endpoint(leg["pool_url"], frozenset(POOL_SCHEMES))
    wallet, worker, password = leg["wallet_address"], context.document["worker_name"], leg.get("pool_password", "")
    validate_values(wallet, worker, password, spec)
    values = {
        "pool": endpoint.url, "user": wallet if "worker" in flags else wallet+"."+worker,
        "worker": worker, "password": password, "algorithm": spec["algorithm"],
    }
    port = context.api_port
    _require(type(port) is int and 1024 <= port <= 65535)
    argv = [str(context.executable)]
    if spec["script_key"] == "onezerominer":
        # OneZeroMiner uses bare host:port for TCP. Preserve TLS explicitly,
        # even for the stratum+tls alias. Bind its API to loopback only.
        host = f"[{endpoint.host}]" if ":" in endpoint.host else endpoint.host
        scheme = "stratum+ssl://" if endpoint.tls or endpoint.scheme == "ssl" else ""
        values["pool"] = f"{scheme}{host}:{endpoint.port}"
        argv.extend(["--api-host", "127.0.0.1", "--disable-telemetry"])
    config = {}
    path = None
    for key in ("pool", "user", "password", "algorithm", "worker", "api"):
        flag = flags.get(key)
        if not flag:
            continue
        if key == "api":
            if flag == "--http-port":
                argv.extend(["--http-host", "127.0.0.1"])
            if flag in ("api_port", "http_port"):
                config[flag.replace("port", "host")] = "127.0.0.1"
            value = port if flag in ("--http-port", "--api-port", "http_port", "api_port") else f"127.0.0.1:{port}"
        else:
            value = values[key]
        if launch["format"] == "json":
            config[flag] = value
        else:
            argv.extend([flag, str(value)])
    if spec["script_key"] == "onezerominer":
        _, tail = onezero_options(leg["extra_config"].get("preset_options", {}), spec["algorithm"])
        argv.extend(tail)
    if config:
        encoded = json.dumps(config, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf8")
        path = context.runtime / ("imported-config-" + hashlib.sha256(encoded).hexdigest() + ".json")
        _write_private_json(path, config)
        argv.extend([launch["config_flag"], str(path)])
    return MinerRuntimePreparation(argv=argv, gpu_mapping=[], config_path=path)

