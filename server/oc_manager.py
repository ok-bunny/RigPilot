"""Controller-owned OC templates, per-card intent and bounded observation history."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Callable

from fastapi import HTTPException

from .miner_adapters import MINER_ADAPTERS
from .pci_identity import board_vendor_label
from .schemas import (
    GpuOcPolicy, GpuSetting, OcGroupedTemplate, OcManagerConfig, OcTemplate, oc_model_key,
)

CAPABILITY = "gpu_oc.manager.v1"
STATUSES = frozenset((
    "written", "waiting", "observing", "verified", "drift", "reset", "blocked",
    "unknown", "failed",
))
OBSERVED_FIELDS = (
    "power_limit_w", "default_power_limit_w", "enforced_power_limit_w", "power_w", "temperature_c",
    "memory_temperature_c", "graphics_clock_mhz", "memory_clock_mhz",
    "core_clock_offset_mhz", "memory_clock_offset_mhz", "fan_percent",
    "utilization_percent",
)
MAX_SAMPLE_AGE = 45
MAX_TEMPLATES = 128


def _read(agent, field: str, default: Any) -> Any:
    try:
        value = json.loads(agent[field])
    except (KeyError, IndexError, ValueError, TypeError):
        return default
    return value if isinstance(value, type(default)) else default


def supported(agent) -> bool:
    return CAPABILITY in _read(agent, "capabilities_json", [])


def require_manager(agent) -> None:
    if not supported(agent):
        raise HTTPException(409, "该设备未上报 OC 管理能力，请升级 Agent 后检查新心跳")


def config(agent) -> dict:
    raw = _read(agent, "oc_manager_config_json", {})
    if not raw:
        return {"enabled": False, "bindings": {}}
    try:
        return OcManagerConfig.model_validate(raw).model_dump()
    except ValueError as exc:
        raise HTTPException(409, "OC 模板绑定异常，请重新保存管理设置") from exc


def _template_rows(db):
    return db.execute("SELECT * FROM oc_templates ORDER BY name COLLATE NOCASE, id")


def _template_record(t) -> dict:
    result = {"id": t["id"], "name": t["name"], "algorithm": t["algorithm"],
              "model": t["model"], "brand": t["brand"], "updated_at": t["updated_at"],
              "policy": json.loads(t["policy_json"]), "setting": json.loads(t["setting_json"])}
    if t["profiles_json"] is not None:
        try:
            result["profiles"] = json.loads(t["profiles_json"])
        except ValueError as exc:
            raise HTTPException(409, "OC 模板型号数据异常，请核对模板库") from exc
    return result


def templates(db: sqlite3.Connection) -> list[dict]:
    return [_template_record(t) for t in _template_rows(db)]


def _group_rules(group: OcGroupedTemplate):
    for profile in group.profiles:
        for override in profile.brands:
            # This is a complete replacement. An empty match intentionally opts out.
            yield {"model": profile.model, "brand": override.brand,
                   "setting": override.parameters(), "policy": override.policy.model_dump()}
        if profile.parameters():
            yield {"model": profile.model, "brand": "", "setting": profile.parameters(),
                   "policy": profile.policy.model_dump()}


def _expand(item: dict):
    if "profiles" not in item:
        yield item
        return
    header = {key: item[key] for key in ("id", "name", "algorithm")}
    try:
        group = OcGroupedTemplate(name=item["name"], algorithm=item["algorithm"],
                                  profiles=item["profiles"])
    except ValueError as exc:
        raise HTTPException(409, "OC 模板型号数据异常，已停止匹配") from exc
    for rule in _group_rules(group):
        yield {**header, **rule}


def _condition_key(item: dict) -> tuple[str, str, str]:
    return _text(item["algorithm"]), oc_model_key(item["model"]), _text(item["brand"])


def template_values(db, body: OcTemplate | OcGroupedTemplate, template_id: str) -> tuple:
    """Keep a single binding ID. Check every effective match atomically, including overrides."""
    profiles_json = None
    if isinstance(body, OcGroupedTemplate):
        rules = list(_group_rules(body))
        profiles_json = json.dumps(body.model_dump(exclude_none=True)["profiles"],
                                   ensure_ascii=False, separators=(",", ":"))
    else:
        rules = [dict(model=body.model, brand=body.brand,
                      setting=body.parameters(), policy=body.policy.model_dump())]
    conditions = {_condition_key({**rule, "algorithm": body.algorithm}) for rule in rules}
    for row in _template_rows(db):
        if row["id"] == template_id:
            if row["profiles_json"] is not None and profiles_json is None:
                raise HTTPException(409, "请刷新后用多型号编辑器修改此模板，防止覆盖其他型号")
            continue
        if _text(row["algorithm"]) != _text(body.algorithm):
            continue
        for item in _expand(_template_record(row)):
            if _condition_key(item) in conditions:
                raise HTTPException(409, f"匹配条件已被模板“{item['name']}”使用，请调整型号或品牌")
    # A legacy reader sees one real, narrow condition, never a wildcard for a group.
    anchor = next(rule for rule in rules if rule["setting"])
    return (body.name, body.algorithm, anchor["model"], anchor["brand"],
            json.dumps(anchor["setting"], separators=(",", ":")),
            json.dumps(anchor["policy"], separators=(",", ":")), profiles_json)


def check_bindings(db: sqlite3.Connection, bindings: dict[str, str]) -> None:
    if not bindings:
        return
    registered = {row["id"] for row in db.execute("SELECT id FROM oc_templates")}
    if not set(bindings.values()) <= registered:
        raise HTTPException(409, "绑定的 OC 模板已不存在")
    keys = ",".join("?" for _ in bindings)
    count = db.execute(
        f"SELECT count(*) FROM flight_sheets WHERE id IN ({keys})", tuple(bindings),
    ).fetchone()[0]
    if count != len(bindings):
        raise HTTPException(409, "绑定的飞行表已不存在")


def device_options(entry: dict, *, manual: bool) -> dict:
    intent = entry.get("intent_id")
    if not intent:
        content = {k: v for k, v in entry["setting"].items() if k != "index"}
        intent = _digest([entry["gpu_uuid"], content])
    return {"source": "device", "policy": entry.get("policy", {}),
            "manual": manual, "intent_id": intent.removeprefix("legacy-")}


def _digest(data: Any) -> str:
    return hashlib.sha256(json.dumps(
        data, sort_keys=True, allow_nan=False, separators=(",", ":"),
    ).encode()).hexdigest()


def validate_policy(gpu: dict, setting: dict, policy: dict, validate: Callable) -> None:
    try:
        options = GpuOcPolicy.model_validate(policy)
    except ValueError as exc:
        raise HTTPException(409, "OC 管理策略校验失败") from exc
    if options.recover_power and not setting.get("power_limit_w"):
        raise HTTPException(409, "启用功耗保护前请设置功耗上限")
    if options.fan:
        if setting.get("fan_percent") is not None:
            raise HTTPException(409, "自动温控与固定风扇百分比不能同时设置")
        for percent in (options.fan.min_percent, options.fan.max_percent):
            validate(gpu, {"index": gpu["index"], "fan_percent": percent})


def _text(value: Any) -> str:
    return " ".join(value.casefold().split()) if isinstance(value, str) else ""


def _select_template(templates: list[dict], gpu: dict, algorithm: str,
                     binding: str | None) -> tuple[str, dict] | None:
    brand = _text(board_vendor_label(gpu.get("board_vendor_id"), gpu.get("board_vendor")))
    model = oc_model_key(_text(gpu.get("name")))
    choices = []
    for item in templates:
        if item["algorithm"] and _text(item["algorithm"]) != _text(algorithm):
            continue
        if item["model"] and (not model or oc_model_key(item["model"]) != model):
            continue
        if item["brand"] and _text(item["brand"]) != brand:
            continue
        score = sum(bool(item[key]) for key in ("algorithm", "model", "brand"))
        choices.append(((item["id"] == binding, score), item))
    if not choices:
        return None
    best = max(score for score, _ in choices)
    matches = [item for score, item in choices if score == best]
    if len(matches) != 1:
        raise HTTPException(409, f"GPU {gpu['index']} 命中多个同等优先级的 OC 模板，请明确绑定或调整条件")
    return ("flight" if best[0] else "algorithm" if best[1] else "default"), matches[0]


def _gpu_leg(sheet) -> tuple[str, bool] | None:
    legs = []
    for prefix in ("", "secondary_"):
        if prefix and not sheet["secondary_coin"]:
            continue
        if sheet[prefix+"miner_type"] == "imported" and isinstance(sheet, dict):
            resource = sheet.get(prefix+"script_resource")
            if resource not in ("cpu", "gpu"):
                raise HTTPException(409, "无法确认脚本飞行表的运行资源")
            if resource == "gpu":
                indices = json.loads(sheet.get(prefix+"device_indices_json") or "[]")
                legs.append((sheet[prefix+"algorithm"], bool(indices)))
            continue
        adapter = MINER_ADAPTERS.get(sheet[prefix + "miner_type"])
        if adapter is None:
            raise HTTPException(409, "当前矿工无法确认 GPU 类型，请使用普通 OC 模式")
        try:
            extra = json.loads(sheet[prefix + "extra_config_json"] or "{}")
            algorithm = sheet[prefix + "algorithm"]
            resource = adapter.algorithm_resource(
                algorithm, coin=sheet[prefix + "coin"], resource_kind=extra.get("resource_kind"),
            )
        except (ValueError, AttributeError) as exc:
            raise HTTPException(409, "无法确认该飞行表的 GPU 算法") from exc
        if resource == "gpu":
            indices = json.loads(sheet[prefix + "device_indices_json"] or "[]")
            legs.append((algorithm or "", bool(indices)))
    if len(legs) > 1 and sheet["secondary_mode"] == "independent":
        raise HTTPException(409, "独立双 GPU 矿工请使用逐卡设置，避免卡序歧义")
    return legs[0] if legs else None


def paused(agent) -> set[str]:
    """A late reset must survive loss of telemetry and an automatic restart."""
    return {
        uid for uid, row in _read(agent, "oc_manager_history_json", {}).items()
        if row.get("hold")
    }


def resolve(db, agent, sheet, desired: list[dict], options: dict,
            validate: Callable, blocked: set[str], *, skipped: list | None = None) -> list[dict]:
    """Preview and dispatch use exactly the same UUID-bound resolution."""
    if not options["enabled"]:
        return []
    require_manager(agent)
    if json.loads(sheet["gpu_oc_json"] or "null"):
        raise HTTPException(409, "该飞行表启用了 SRBMiner OC，请先移除矿工 OC 或关闭统一模板")
    leg = _gpu_leg(sheet)
    if not leg:
        return []
    algorithm, selected = leg
    if selected:
        raise HTTPException(409, "矿工选择了特定显卡，无法安全映射矿工编号与 GPU UUID，请使用逐卡设置")
    rules = [rule for item in templates(db) for rule in _expand(item)]
    binding = options["bindings"].get(sheet["id"])
    if binding and not any(t["id"] == binding for t in rules):
        raise HTTPException(409, "飞行表绑定的 OC 模板已不存在，请重新选择")
    by_uid = {item["gpu_uuid"]: item for item in desired}
    history_hold = paused(agent)
    result = []
    for uid, gpu in cards(_read(agent, "metrics_json", {}), strict=True).items():
        if uid in blocked or uid in history_hold:
            continue
        template = None
        if uid in by_uid:
            entry = by_uid[uid]
            setting = {**entry["setting"], "index": gpu["index"]}
            manager = device_options(entry, manual=False)
        else:
            selected_template = _select_template(rules, gpu, algorithm, binding)
            if not selected_template:
                continue
            source, template = selected_template
            if not template["setting"]:
                if skipped is not None:
                    skipped.append({"index": gpu["index"], "gpu_uuid": uid,
                                    "template_name": template["name"], "brand": template["brand"]})
                continue
            setting = {**template["setting"], "index": gpu["index"]}
            manager = {
                "source": source, "manual": False, "policy": template["policy"],
                "intent_id": _digest([uid, sheet["id"], template["id"], algorithm,
                                     template["setting"], template["policy"], source]),
            }
        validate(gpu, setting)
        validate_policy(gpu, setting, manager["policy"], validate)
        result.append({
            "gpu_uuid": uid, "index": gpu["index"], "setting": setting,
            "template_id": template["id"] if template else None,
            "template_name": template["name"] if template else None,
            "brand": board_vendor_label(gpu.get("board_vendor_id"), gpu.get("board_vendor")),
            **manager,
        })
    return sorted(result, key=lambda item: item["index"])


def wire(rows: list[dict]) -> list[dict]:
    return [
        {"expected_gpu_uuid": row["gpu_uuid"], "setting": row["setting"],
         "oc_manager": {k: row[k] for k in ("intent_id", "source", "manual", "policy")}}
        for row in rows
    ]


def receipt_matches(payload: dict, result: dict) -> bool:
    """Bind acceptance of each scheduled target, not sustained OC success."""
    def confirmed(options, state):
        return (isinstance(state, dict) and state.get("intent_id") == options["intent_id"]
                and state.get("status") in ("written", "waiting"))

    if "oc_manager" in payload:
        return confirmed(payload["oc_manager"], result.get("oc_manager"))
    if "oc_plan" not in payload:
        return True
    receipt = result.get("gpu_oc")
    plan = payload["oc_plan"]
    if (not isinstance(receipt, dict) or receipt.get("source") != "oc_manager"
            or type(receipt.get("settings_count")) is not int
            or receipt["settings_count"] != len(plan)
            or not isinstance(receipt.get("states"), list)
            or len(receipt["states"]) != len(plan)):
        return False
    return all(confirmed(row["oc_manager"], state)
               for row, state in zip(plan, receipt["states"]))


def device_cards(metrics: dict) -> dict[str, dict]:
    """Use the same ambiguity checks on manual and automatic per-card requests.

    Legacy reports can omit the vendor or encode the NVML index as text.
    Reject a truncated inventory instead of choosing the first matching card.
    """
    raw = metrics.get("gpus") if isinstance(metrics, dict) else None
    if not isinstance(raw, list) or len(raw) > 32:
        return {}
    normalized = []
    for candidate in raw:
        if not isinstance(candidate, dict):
            continue
        index = candidate.get("index")
        if isinstance(index, str) and re.fullmatch(r"[0-9]{1,2}", index):
            index = int(index)
        uid = candidate.get("uuid")
        normalized.append({**candidate, "vendor": candidate.get("vendor") or "nvidia",
                           "index": index, "uuid": uid.strip() if isinstance(uid, str) else None})
    return cards({"gpus": normalized})


def cards(metrics: dict, *, strict: bool = False) -> dict[str, dict]:
    raw = metrics.get("gpus")
    if not isinstance(raw, list) or len(raw) > 32:
        if strict:
            raise HTTPException(409, "请等待完整 GPU 清单后再应用 OC 模板")
        return {}
    by_uid = {}
    nvidia = [gpu for gpu in raw if isinstance(gpu, dict) and _text(gpu.get("vendor")) == "nvidia"]
    uids = Counter(g["uuid"].casefold() for g in nvidia if isinstance(g.get("uuid"), str))
    indices = Counter(g["index"] for g in nvidia if type(g.get("index")) is int)
    for gpu in nvidia:
        uid, index = gpu.get("uuid"), gpu.get("index")
        if (not isinstance(uid, str) or not re.fullmatch(r"GPU-[!-~]{1,124}", uid)
                or type(index) is not int or not 0 <= index <= 31
                or uids[uid.casefold()] != 1 or indices[index] != 1
                or gpu.get("driver_available") is False):
            if strict:
                raise HTTPException(409, "显卡驱动、UUID 或卡序异常，已暂停 OC 模板")
            continue
        by_uid[uid] = gpu
    if strict and not by_uid:
        raise HTTPException(409, "无法确认可用的 NVIDIA 显卡，已暂停 OC 模板")
    return by_uid


def _time(value: Any) -> datetime | None:
    if not isinstance(value, str) or len(value) > 64:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (OverflowError, ValueError):
        return None


def fresh(timestamp: Any, now: datetime) -> bool:
    parsed = _time(timestamp)
    return parsed is not None and -5 <= (now - parsed).total_seconds() <= MAX_SAMPLE_AGE


def _setting(data: Any, index: int) -> dict | None:
    if not isinstance(data, dict):
        return None
    try:
        return GpuSetting.model_validate({**data, "index": index}).model_dump(exclude_none=True)
    except ValueError:
        return None


def targets(saved: list[dict], scope: dict) -> dict[str, dict]:
    """Never use the editable template library to interpret a running session."""
    if scope.get("stopped"):
        return {}
    # A removed single-card setting must not be resurrected from a launch
    # snapshot after an explicit reset. Only keep template-owned parameters.
    by_uid = {row["expected_gpu_uuid"]: row for row in scope.get("oc_plan", [])
              if row["oc_manager"]["source"] != "device"}
    for item in saved:
        uid = item["gpu_uuid"]
        by_uid[uid] = {
            "setting": item["setting"],
            "oc_manager": device_options(item, manual=False),
            "blocked": bool(item.get("replay_block")),
        }
    return by_uid


def _matches(row: dict, target: dict | None, owned: set[str]) -> bool:
    uid = row["gpu_uuid"]
    if row["source"] == "srbminer":
        return uid in owned
    if uid in owned or not target or row["source"] != target["oc_manager"]["source"]:
        return False
    return (target["oc_manager"]["intent_id"] == row["intent_id"]
            and {**target["setting"], "index": row["index"]} == row["desired"])


def _events(previous: list, incoming: Any, now: datetime) -> list[dict]:
    seen = {(e["at"], e["code"]) for e in previous}
    if isinstance(incoming, list):
        for event in incoming[-16:]:
            if not isinstance(event, dict):
                continue
            stamp, code = event.get("at"), event.get("code")
            parsed = _time(stamp)
            if (parsed and -5 <= (now - parsed).total_seconds() <= 86400 * 7
                    and isinstance(code, str) and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,64}", code)):
                seen.add((stamp, code))
    return [{"at": t, "code": code} for t, code in sorted(seen, key=lambda s: (_time(s[0]), s[1]))[-16:]]


def ingest(db, agent, saved: list[dict], scope: dict, owned: set[str], report: Any) -> None:
    """Ignore ambiguous, superseded, replayed or stale samples without dropping a heartbeat."""
    if not supported(agent) or not isinstance(report, dict) or report.get("version") != 1:
        return
    rows = report.get("rows")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 32:
        return
    received = _time(agent["last_seen"])
    if received is None:
        return
    metrics = _read(agent, "metrics_json", {})
    boot_at = _time(metrics.get("boot_time"))
    known = cards(metrics)
    intent = targets(saved, scope)
    counts = Counter(row.get("gpu_uuid") for row in rows
                     if isinstance(row, dict) and isinstance(row.get("gpu_uuid"), str))
    history = _read(agent, "oc_manager_history_json", {})
    changed = False
    for record in rows:
        if not isinstance(record, dict):
            continue
        uid = record.get("gpu_uuid")
        if not isinstance(uid, str) or counts[uid] != 1:
            continue
        previous = history.get(uid, {})
        index = record.get("index")
        at = record.get("observed_at")
        sampled, last = _time(at), _time(previous.get("observed_at"))
        status, source = record.get("status"), record.get("source")
        intent_id = record.get("intent_id")
        if (type(index) is not int or not 0 <= index <= 31
                or (uid in known and known[uid]["index"] != index)
                or not sampled or not fresh(at, received) or (last and sampled < last)
                or (boot_at and sampled < boot_at)
                or not isinstance(status, str) or status not in STATUSES
                or source not in ("device", "default", "algorithm", "flight", "srbminer")
                or not isinstance(intent_id, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,64}", intent_id)):
            continue
        desired = _setting(record.get("desired"), index)
        if not desired:
            continue
        item = {"gpu_uuid": uid, "index": index, "source": source, "status": status,
                "intent_id": intent_id, "desired": desired, "observed_at": at,
                "received_at": agent["last_seen"]}
        target = intent.get(uid)
        if uid not in known:
            # A lost GPU can vanish from inventory before its error arrives.
            # Only accept the fault latch for an exact saved intent and
            # previously bound index. Never use these numbers for recovery.
            if (status not in ("blocked", "reset") or record.get("protected") is not True
                    or not target or uid in owned or target["setting"]["index"] != index
                    or not _matches(item, target, owned)):
                continue
        legacy = (intent_id == "legacy" and source == "device" and uid not in owned
                  and target and target["oc_manager"]["source"] == "device"
                  and {**target["setting"], "index": index} == desired)
        if not _matches(item, target, owned) and not legacy:
            continue
        if last and sampled == last:
            # The sampler and heartbeat run on different cadences. An exact
            # repeat is still visible but must never move the observation time.
            if all(item[key] == previous.get(key) for key in (
                "index", "source", "status", "intent_id", "desired", "observed_at",
            )):
                previous["received_at"] = agent["last_seen"]
                changed = True
            continue
        observed = record.get("observed") if uid in known else None
        item["observed"] = {
            key: observed[key] for key in OBSERVED_FIELDS
            if isinstance(observed, dict) and type(observed.get(key)) in (int, float)
            and -1e6 < observed[key] < 1e6
        }
        if not item["observed"] and status == "verified":
            item["status"] = "unknown"
        item["events"] = _events(previous.get("events", []), record.get("events"), received)
        item["protected"] = record.get("protected") is True
        item["power_ready"] = record.get("can_restore_power") is True
        if isinstance(record.get("policy"), dict):
            try:
                item["policy"] = GpuOcPolicy.model_validate(record["policy"]).model_dump()
            except ValueError:
                pass
        pending = record.get("pending_fields")
        item["pending_fields"] = [key for key in ("core_clock_offset_mhz", "memory_clock_offset_mhz")
                                  if isinstance(pending, list) and key in pending and key in desired]
        # An apparent recovery of the same driver session must not quietly
        # clear the original safety latch. Keep its ID across intermediate
        # "written" and "observing" samples of a new manual intent.
        hold_id = previous.get("hold_intent_id")
        if status in ("reset", "blocked", "failed") or item["protected"]:
            hold_id = intent_id
        elif (source == "device" and not legacy and item["status"] == "verified"
              and hold_id != intent_id):
            hold_id = None
        item["hold"] = bool(hold_id)
        if hold_id:
            item["hold_intent_id"] = hold_id
            if item["status"] == "verified":
                item["status"] = "blocked"
        # Only a previously authorised controller value can become a restore target.
        # Never promote incoming historical settings or a miner-owned CLI receipt.
        item["stable"] = previous.get("stable")
        candidate = record.get("stable")
        if (item["status"] == "verified" and source != "srbminer" and not legacy
                and isinstance(candidate, dict) and candidate.get("intent_id") == intent_id
                and _setting(candidate.get("setting"), index) == desired
                and type(candidate.get("seconds")) is int and candidate["seconds"] >= 60
                and _time(candidate.get("at")) and _time(candidate["at"]) <= sampled):
            item["stable"] = {"at": candidate["at"], "setting": desired,
                              "policy": target["oc_manager"]["policy"]}
            for field in ("avg_power_w", "avg_hashrate", "seconds"):
                value = candidate.get(field)
                if type(value) in (float, int) and 0 <= value < 1e30:
                    item["stable"][field] = value
            for field in ("algorithm", "driver_version"):
                value = candidate.get(field)
                if isinstance(value, str) and value.isprintable() and len(value) <= 80:
                    item["stable"][field] = value
        history[uid] = item
        changed = True
    if changed:
        # Bound cardinality when cards get replaced. Do not silently drop a held
        # card in favour of a previously unseen sample.
        kept = sorted(history.items(), key=lambda pair: (
            bool(pair[1].get("hold")), pair[1]["received_at"]), reverse=True)[:64]
        db.execute(
            "UPDATE agents SET oc_manager_history_json=? WHERE id=?",
            (json.dumps(dict(kept), separators=(",", ":")), agent["id"]),
        )


def snapshot(agent, view: dict, scope: dict) -> dict:
    now = datetime.now(timezone.utc)
    known = cards(view["metrics"]) if isinstance(view["metrics"], dict) else {}
    intent = targets(view["desired_gpu_oc"], scope)
    owned = set(view["flight_gpu_oc_uuids"])
    rows = []
    for uid, row in _read(agent, "oc_manager_history_json", {}).items():
        target = intent.get(uid)
        if uid not in known:
            if not row.get("hold") or not target or not _matches(row, target, owned):
                continue
            row["missing"] = True
        stale = (view["status"] != "online" or CAPABILITY not in view["capabilities"]
                 or row["received_at"] != view["last_seen"]
                 or uid not in known or known[uid]["index"] != row["index"]
                 or not fresh(row["observed_at"], now)
                 or not _matches(row, target, owned))
        row["stale"] = stale
        if not stale and target and uid not in owned:
            row.setdefault("policy", target["oc_manager"]["policy"])
        eligible = (not stale and uid not in owned and target is not None
                    and not target.get("blocked") and not row.get("hold")
                    and row["status"] in ("drift", "verified"))
        observed = row.get("observed", {})
        limit = observed.get("power_limit_w")
        requested = row["desired"].get("power_limit_w")
        row["can_restore_power"] = bool(
            eligible and row["status"] == "drift" and row.get("power_ready") and requested and limit
            and limit > requested + 0.01 and not row["pending_fields"]
            and limit == observed.get("enforced_power_limit_w") == observed.get("default_power_limit_w")
        )
        row["can_restore_stable"] = bool(eligible and row.get("stable"))
        rows.append(row)
    return {"version": 1, "rows": sorted(rows, key=lambda item: item["index"]), **config(agent)}
