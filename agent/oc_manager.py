"""Per-GPU observation and explicitly opted-in OC controls.

Only the agent owns timers. A timer is scoped to one UUID, saved setting,
process incarnation and configuration. No delayed offset survives a restart.
No controller round trip or shared sampler is needed for a protection check.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import stat
import tempfile
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Mapping

from .config import AgentConfig
from .fsutil import fsync_directory, is_link_or_reparse
from .gpu_oc import GpuOcError, gpu_oc_state_path
from .mining_commands import validate_gpu_profile
from . import oc_sensors

LOG = logging.getLogger(__name__)
CAPABILITY = "gpu_oc.manager.v1"
OFFSETS = ("core_clock_offset_mhz", "memory_clock_offset_mhz")
CLOCKS = {"core_clock_lock_mhz": "graphics_clock_mhz", "memory_clock_lock_mhz": "memory_clock_mhz"}
LEASE = 45
MAX_ROWS = 32


def utc(at: float) -> str:
    return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec="milliseconds")


def session_key(live: Mapping[str, Any] | None) -> str:
    """Bind to the GPU worker, including process creation time, never PID alone."""
    if not live or not live.get("flight_sheet_id"):
        return ""
    worker = (live.get("roles") or {}).get("primary", live)
    if not worker.get("pid") or not worker.get("create_time"):
        return ""
    key = (live["flight_sheet_id"], worker["pid"], worker["create_time"])
    return hashlib.sha256(json.dumps(key).encode()).hexdigest()


def baseline(target: dict, options: Mapping) -> dict:
    policy = options.get("policy") or {}
    delayed = policy.get("delay_seconds") or policy.get("wait_for_load")
    return {k: 0 if delayed and k in OFFSETS and v > 0 else v for k, v in target.items()}


def _check_values(expected: dict, observed: dict) -> str:
    """An idle/downclocked GPU and a stricter external cap are not drift."""
    unknown = False
    # Compare power independently of JSON field order. A default reset can
    # simultaneously drop offsets and invalidate the original power limit.
    for k in sorted(expected, key=lambda key: key != "power_limit_w"):
        requested = expected[k]
        if k == "index":
            continue
        measurement = CLOCKS.get(k, "fan_target_percent" if k == "fan_percent" else k)
        actual = observed.get(measurement)
        if actual is None:
            unknown = True
            continue
        if k == "power_limit_w":
            if abs(actual - requested) > 0.01:
                return "power_lost" if actual > requested else "limited"
            if observed.get("enforced_power_limit_w", requested) > requested + 0.01:
                return "power_lost"
        elif k in CLOCKS:
            tolerance = 14 if k == "core_clock_lock_mhz" else 0
            if actual > requested + tolerance:
                return "drift"
            if actual < requested - tolerance:
                unknown = True
        elif actual != requested:
            return "drift"
    return "unknown" if unknown else "matched"


@dataclass
class Card:
    uid: str
    desired: dict
    options: dict
    applied: dict
    session: str
    started: float
    since: float
    status: str = "written"
    observed: dict = field(default_factory=dict)
    seen: float = 0
    next_due: float = 0
    matched_since: float | None = None
    samples: int = 0
    watts: float = 0
    power_samples: int = 0
    rate: float = 0
    rates: int = 0
    losses: int = 0
    loaded: int = 0
    fan: int | None = None
    fan_disabled: bool = False
    events: list = field(default_factory=list)
    algorithm: str = ""
    driver: str = ""
    cancelled: bool = False
    inaccessible: bool = False
    needs_binding: bool = False
    remapped: bool = False
    last_rate: float = 0

    @property
    def index(self):
        return self.desired["index"]

    @property
    def pending(self):
        return [k for k in OFFSETS if self.desired.get(k) != self.applied.get(k)]

    @property
    def source(self):
        return self.options["source"]

    def clear_window(self):
        self.matched_since = None
        self.samples = self.watts = self.power_samples = self.rate = self.rates = 0

    def event(self, code: str, at: float):
        if not self.events or self.events[-1]["code"] != code:
            self.events = [*self.events[-5:], {"code": code, "at": utc(at)}]


class OcManager:
    def __init__(self, config: AgentConfig, backend: Callable, miner: Callable, *,
                 clock=time.monotonic, wall=time.time):
        self.config, self.backend, self.miner = config, backend, miner
        self.clock, self.wall = clock, wall
        self.enabled = (config.allow_gpu_oc and not config.dry_run
                        and "nvidia" in config.gpu_oc_allowed_vendors)
        self.path = gpu_oc_state_path(config).with_name("rigpilot-oc-monitor.json")
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.thread: threading.Thread | None = None
        self.cards: dict[str, Card] = {}
        self.records: dict[str, dict] = {}
        self.loaded = False
        self.last_event = wall()
        self._report: dict = {}
        self._rates: tuple[float, dict, str] = (0, {}, "")
        self.authenticated = False
        self.dirty = False
        self.failed_store = False

    def snapshot(self):
        # Published snapshots are immutable by convention. Heartbeats never
        # wait on a driver call or on a filesystem lock.
        return self._report

    def _publish(self):
        rows = []
        for c in self.cards.values():
            if c.needs_binding:
                continue
            r = self.records.get(c.uid, {})
            rows.append(dict(gpu_uuid=c.uid, index=c.index,
                             intent_id=c.options["intent_id"], source=c.source,
                             status=c.status, observed_at=utc(c.seen) if c.seen else None,
                             desired=c.desired, observed=c.observed, events=c.events,
                             stable=r.get("stable"), pending_fields=c.pending if not c.cancelled else [],
                             policy=c.options["policy"] if not c.cancelled else {},
                             can_restore_power=bool(
                                 c.status == "drift" and c.losses >= 2 and c.session and not c.cancelled
                                 and c.source != "srbminer" and c.options["intent_id"] != "legacy"
                                 and self._recoverable(c, c.observed)),
                             protected=bool(r.get("blocked"))))
        self._report = {"version": 1, "rows": rows}

    def feed(self, status: Mapping[str, Any]):
        rates = {}
        if status.get("process_verified") and status.get("state") == "running":
            details = status.get("hashrate_details") or {}
            primary = (details.get("primary", {}) if isinstance(details, dict)
                       else details[0] if isinstance(details, list) and details else {})
            if isinstance(primary, dict):
                for item in (primary.get("gpu_hashrates") or [])[:32]:
                    if not isinstance(item, dict):
                        continue
                    index, rate = item.get("index"), item.get("hashrate")
                    if (type(index) is int and type(rate) in (int, float)
                            and math.isfinite(rate) and rate > 0 and item.get("hashrate_unit") == "H/s"):
                        rates[index] = rate
        self._rates = self.clock(), rates, str(status.get("flight_sheet_id") or "")

    def _session(self) -> tuple[str, str]:
        try:
            live = self.miner(self.config).running() if self.config.managed_mining_enabled else None
            return session_key(live), str((live or {}).get("flight_sheet_id") or "")
        except (OSError, RuntimeError, ValueError, AttributeError):
            return "", ""

    def _save(self):
        if not self.dirty:
            return
        tmp = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            if is_link_or_reparse(self.path.parent.lstat()):
                raise OSError("unsafe OC monitor path")
            # Inactive histories are bounded. Never evict an active fault latch.
            retained = {u: r for u, r in self.records.items() if u in self.cards or r.get("blocked")}
            for uid in reversed(self.records):
                if len(retained) >= 64:
                    break
                retained.setdefault(uid, self.records[uid])
            if len(retained) > 128:
                raise OSError("too many unresolved OC faults")
            with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=self.path.parent,
                                             prefix=".oc-monitor-", delete=False) as out:
                tmp = out.name
                json.dump({"version": 1, "records": retained}, out, allow_nan=False, separators=(",", ":"))
                out.flush()
                os.fsync(out.fileno())
            os.replace(tmp, self.path)
            tmp = None
            fsync_directory(self.path.parent)
            self.records = retained
            self.dirty = False
            self.failed_store = False
        except (OSError, TypeError, ValueError) as err:
            self.failed_store = True
            raise RuntimeError("OC monitor state unavailable") from err
        finally:
            if tmp:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    def _load(self):
        if self.loaded:
            return
        from .commands import _load_gpu_oc_state_record
        records = {}
        try:
            s = self.path.lstat()
        except FileNotFoundError:
            pass
        else:
            if (is_link_or_reparse(s) or not stat.S_ISREG(s.st_mode) or s.st_size > 512 * 1024
                    or s.st_nlink != 1 or is_link_or_reparse(self.path.parent.lstat())):
                raise RuntimeError("unsafe OC monitor file")
            data = json.loads(self.path.read_bytes())
            if not isinstance(data, dict) or data.get("version") != 1:
                raise RuntimeError("unsupported OC monitor file")
            records = data.get("records")
            if (not isinstance(records, dict) or len(records) > 128 or
                    not all(isinstance(r, dict) for r in records.values())):
                raise RuntimeError("invalid OC monitor records")
        self.records = records
        _, devices, _ = _load_gpu_oc_state_record(self.config)
        # Bootstrap read-only for historical settings. Re-enable a saved policy
        # only for the same process incarnation and exact NVML journal entry.
        session, _ = self._session() if any(
            records.get(uid, {}).get("active") for uid in devices
        ) else ("", "")
        now, wall = self.clock(), self.wall()
        release_fans = []
        for uid, setting in devices.items():
            rec = self.records.setdefault(uid, {})
            opts = {"source": "device", "policy": {}, "intent_id": "legacy", "manual": False}
            desired = setting
            saved = rec.get("active")
            if isinstance(saved, dict) and saved.get("applied") == setting:
                desired = saved["desired"]
                opts = saved["options"]
                self._validate(uid, desired, opts)
                if (desired != setting and baseline(desired, opts) != setting) or opts.get("power_only"):
                    raise RuntimeError("OC monitor does not match applied device state")
                if saved.get("session") != session or not session:
                    opts = {**opts, "policy": {}}
            # The v2 journal stores an index hint, not a hardware identity.
            # In particular two entries may share a hint after a partial swap.
            c = Card(uid, desired, opts, setting, session, now, wall, needs_binding=True)
            if rec.get("blocked") or c.pending:
                c.status, c.cancelled = "blocked", True
                if not rec.get("blocked"):
                    rec["blocked"] = "delay_cancelled"
                    self.dirty = True
                c.event(str(rec["blocked"])[:48], wall)
            # A crash can leave the last manual fan target behind. Restore
            # only an explicitly journalled automatic fan on its own GPU.
            if (rec.get("fan_owned") and "fan_percent" not in setting and
                    isinstance(saved, dict) and saved.get("applied") == setting
                    and rec.get("blocked") not in ("gpu_lost", "reset_required", "xid_79")):
                release_fans.append(uid)
            self.cards[uid] = c
        if release_fans:
            self._bind_restored()
            for uid in release_fans:
                if uid in self.cards:
                    self.cards[uid].fan = -1
                    self._release(self.cards[uid])
        self.loaded = True
        self._save()
        self._publish()

    def _bind_restored(self):
        """Resolve journal entries before sampling or releasing an owned fan.

        Keep the journal untouched until a UUID-bound command succeeds. A
        move may resume observation, never a timer or a stale write policy.
        """
        pending = [c for c in self.cards.values() if c.needs_binding]
        if not pending:
            return
        from .commands import _enumerate_gpu_oc_device_indices
        backend = self.backend()
        current = _enumerate_gpu_oc_device_indices(backend)
        if (len({uid.casefold() for uid in current}) != len(current)
                or _enumerate_gpu_oc_device_indices(backend) != current):
            raise RuntimeError("GPU identity changed during OC monitor startup")
        for c in pending:
            index = current.get(c.uid)
            if index is None:
                # Retain its journal and any fault, never poll the new occupant.
                self.cards.pop(c.uid)
                continue
            if index != c.index:
                c.desired = {**c.desired, "index": index}
                c.applied = {**c.applied, "index": index}
                c.options = {**c.options, "policy": {}}
                c.remapped = True
                c.event("index_remapped", self.wall())
            c.needs_binding = False

    def _validate(self, uid, desired, options):
        validate_gpu_profile({
            "gpu_profile_id": "device-oc-guard", "name": "OC", "vendor": "nvidia",
            "expected_gpu_uuid": uid, "mode": "replace_one", "previous_index": desired["index"],
            "settings": [desired], "oc_manager": options,
        }, self.config)

    @contextmanager
    def mutation(self, *, teardown=False):
        if not self.enabled:
            yield
            return
        if not self.lock.acquire(timeout=5):
            raise RuntimeError("OC monitor busy, write refused")
        try:
            try:
                self._load()
            except (OSError, ValueError, KeyError, TypeError, RuntimeError) as exc:
                if not teardown:
                    raise RuntimeError("cannot verify OC manager state") from exc
            yield
        finally:
            self.lock.release()


    def preflight(self, uid: str, target: dict, options: dict):
        """Gate all replays, including those from a new launch of the same sheet."""
        if not self.enabled:
            raise RuntimeError("GPU OC disabled")
        self._validate(uid, target, options)
        if uid in self.cards and self.cards[uid].source == "srbminer":
            raise RuntimeError("GPU is currently controlled by SRBMiner")
        prior = self.records.get(uid, {})
        if prior.get("blocked") and not options["manual"]:
            raise RuntimeError("automatic OC blocked by a previous GPU fault")
        self._bind_restored()
        if (options["policy"].get("fan") or options["policy"].get("delay_seconds")
                or options["policy"].get("wait_for_load") or options["policy"].get("recover_power")):
            if not self.config.managed_mining_enabled:
                raise RuntimeError("OC controls require a verified managed miner")
        self.backend().verify_device_uuid(target["index"], uid)

    def _active(self, c):
        self.records.setdefault(c.uid, {})["active"] = dict(
            desired=c.desired, options=c.options, applied=c.applied, session=c.session)
        self.dirty = True

    def register(self, uid, target, options, applied, *, algorithm="", session=None):
        if not self.enabled:
            return {}
        now, wall = self.clock(), self.wall()
        if session is None:
            session, _ = self._session()
        if not algorithm and session:
            from .commands import _active_flight_gpu_oc_document
            try:
                sheet = _active_flight_gpu_oc_document(self.config) or {}
                algorithm = str((sheet.get("primary") or {}).get("algorithm") or "")[:64]
            except (RuntimeError, OSError, AttributeError):
                pass
        previous = self.cards.get(uid)
        rec = self.records.setdefault(uid, {})
        if options.get("manual"):
            rec.pop("blocked", None)
        c = Card(uid, dict(target), options, dict(applied), session, now, wall, algorithm=algorithm)
        if previous:
            c.events = list(previous.events)
        if c.pending:
            c.status = "waiting"
        c.event("delay_started" if c.pending else "written", wall)
        self.cards[uid] = c
        if c.source != "srbminer":
            self._active(c)
            self._save()
        self._publish()
        return dict(intent_id=options["intent_id"], status=c.status, pending_fields=c.pending)

    def _release(self, c):
        if c.fan is None:
            return
        try:
            oc_sensors.set_fan(self.backend(), c.index, c.uid, None)
        except (OSError, RuntimeError):
            c.event("fan_failed", self.wall())
            raise
        c.fan = None
        self.records[c.uid].pop("fan_owned", None)
        self.dirty = True
        self._save()
        c.event("fan_released", self.wall())

    def release(self, uids=None):
        for uid, c in list(self.cards.items()):
            if uids is None or uid in uids:
                self._release(c)

    def forget(self, uids=None):
        for uid in list(self.cards):
            if uids is None or uid in uids:
                c = self.cards.pop(uid)
                if c.source != "srbminer":
                    self.records[uid].pop("active", None)
                    self.dirty = True
        self._publish()
        self._save()

    def block(self, c, code, *, inaccessible=False):
        rec = self.records[c.uid]
        if not rec.get("blocked"):
            rec["blocked"] = code
            self.dirty = True
        c.cancelled = True
        c.status = "reset" if code == "nvidia_tdr" else "blocked"
        c.event(code, self.wall())
        c.clear_window()
        if inaccessible:
            # NVML explicitly prohibits continued access until reset.
            c.inaccessible = True
            c.fan = None
        elif c.fan is not None or rec.get("fan_owned"):
            if c.fan is None:
                c.fan = -1
            try:
                self._release(c)
            except (OSError, RuntimeError):
                c.event("fan_failed", self.wall())

    def _assert_current(self, c):
        from .commands import _load_gpu_oc_state_record
        if (not self.enabled or self.stop.is_set() or self.failed_store
                or not self.authenticated or c.cancelled or self.cards.get(c.uid) is not c
                or c.source == "srbminer" or self.records[c.uid].get("blocked")):
            raise RuntimeError("OC action is no longer authorized")
        session, _ = self._session()
        if not c.session or session != c.session:
            raise RuntimeError("OC worker identity changed")
        self._validate(c.uid, c.desired, c.options)
        _, devices, _ = _load_gpu_oc_state_record(self.config)
        if devices.get(c.uid) != c.applied:
            raise RuntimeError("OC journal changed")
        return devices

    def _recoverable(self, c, observed):
        want = c.desired.get("power_limit_w")
        current = observed.get("power_limit_w")
        enforced = observed.get("enforced_power_limit_w")
        return bool(not c.remapped and want and current and enforced and current > want + 0.01
                    and enforced == current == observed.get("default_power_limit_w")
                    and not c.pending)

    def restore_power(self, uid, target, options):
        """Write exactly one limit. Never pass a full profile to transition here."""
        c = self.cards.get(uid)
        if (not c or c.options["intent_id"] != options["intent_id"]
                or c.index != target["index"] or c.desired.get("power_limit_w") != target["power_limit_w"]
                or c.status != "drift" or c.losses < 2 or self.wall() - c.seen > LEASE):
            raise RuntimeError("power loss is not confirmed for this OC intent")
        self._assert_current(c)
        backend = self.backend()
        obs = oc_sensors.sample_gpu(backend, c.index, uid)
        if not self._recoverable(c, obs):
            raise RuntimeError("cannot confirm a reset to the default power limit")
        record = self.records[uid]
        if not options.get("manual") and record.get("attempt") == options["intent_id"]:
            raise RuntimeError("automatic power recovery already attempted")
        record["attempt"] = options["intent_id"]
        self.dirty = True
        self._save()
        try:
            row = {**target, "_expected_gpu_uuid": uid}
            backend.restore_power_limit(c.index, uid, target["power_limit_w"])
            result = {"operations": [{"index": c.index, "applied": ["power_limit_w"]}],
                      "reset": [], "oc_manager": {"status": "written", "intent_id": options["intent_id"]}}
            verified = backend.verify_applied([row])
            if not verified or verified[0]["status"] != "matched":
                raise RuntimeError("power limit recovery could not be verified")
        except (OSError, RuntimeError) as exc:
            self.block(c, "recovery_failed", inaccessible=getattr(exc, "hardware_fault", False))
            self._save()
            self._publish()
            raise
        c.status, c.losses = "written", 0
        c.observed, c.seen = {}, 0
        c.started = c.next_due = self.clock()
        c.event("power_restored", self.wall())
        self._publish()
        return result

    def _offset(self, c):
        from .commands import _transition_gpu_oc, _persist_gpu_oc_transition
        devices = self._assert_current(c)
        # Locks must still be present before raising offsets. Never reset or
        # replay a power, clock or fan field to repair a discrepancy here.
        fields = c.pending
        old, new = ({"index": c.index, **{k: row[k] for k in fields}}
                    for row in (c.applied, c.desired))
        ids = {c.index: c.uid}
        result = _transition_gpu_oc(self.backend(), [old], [new], ids, config=self.config)
        devices[c.uid] = c.desired
        _persist_gpu_oc_transition(self.config, list(devices.values()), devices, [old], [new], ids, result)
        c.applied = c.desired.copy()
        c.status, c.started, c.since = "written", self.clock(), self.wall()
        c.clear_window()
        c.event("offset_applied", c.since)
        self._active(c)
        self._save()


    def _fan(self, c, sample):
        rule = c.options["policy"].get("fan")
        if not rule or c.fan_disabled:
            return
        core, mem = sample.get("temperature_c"), sample.get("memory_temperature_c")
        mem_target = rule.get("memory_target_c")
        if core is None or (mem_target is not None and mem is None):
            self._release(c)
            c.event("sensor_missing", self.wall())
            c.fan_disabled = True
            return
        minimum = max(rule["min_percent"], sample.get("fan_min_percent", 30))
        maximum = min(rule["max_percent"], sample.get("fan_max_percent", 100))
        if maximum < minimum:
            self._release(c)
            c.event("fan_failed", self.wall())
            c.fan_disabled = True
            return
        delta = core - rule["target_c"]
        if mem_target is not None:
            delta = max(delta, mem - mem_target)
        # Slow downward movement, faster rise, ±2 °C dead band. Yield to
        # firmware instead of forcing an insufficient ceiling on overload.
        if delta >= 10:
            self._release(c)
            c.fan_disabled = True
            c.event("thermal_guard", self.wall())
            return
        last = c.fan if c.fan is not None else sample.get("fan_percent")
        if last is None:
            c.event("sensor_missing", self.wall())
            return
        change = 8 if delta > 5 else 4 if delta > 2 else -3 if delta < -2 else 0
        target = int(min(maximum, max(minimum, last + change)))
        if c.fan is not None and sample.get("fan_target_percent", c.fan) != c.fan:
            self._release(c)
            c.fan_disabled = True
            return
        if target == c.fan:
            return
        self._assert_current(c)
        if c.fan is None:
            self.records[c.uid]["fan_owned"] = True
            self.dirty = True
            self._save()
        oc_sensors.set_fan(self.backend(), c.index, c.uid, target)
        c.fan = target

    def _window(self, c, now, wall, flight_id):
        c.status = "observing"
        if c.matched_since is None:
            c.matched_since = now
        c.samples += 1
        if c.observed.get("power_w") is not None:
            c.watts += c.observed["power_w"]
            c.power_samples += 1
        at, rates, sheet = self._rates
        if (at > c.last_rate and 0 <= now - at < 20 and c.index in rates and flight_id == sheet):
            c.rates += 1
            c.rate += rates[c.index]
            c.last_rate = at
        seconds = int(now - c.matched_since)
        if seconds < 60 or c.samples < 6:
            return
        c.status = "verified"
        rec = self.records[c.uid]
        if (rec.get("stable", {}).get("intent_id") != c.options["intent_id"]
                or rec.get("stable", {}).get("setting") != c.desired):
            stable = {"at": utc(wall), "setting": c.desired, "seconds": seconds,
                      "intent_id": c.options["intent_id"], "algorithm": c.algorithm,
                      "driver_version": c.observed.get("driver_version", "")}
            if c.power_samples:
                stable["avg_power_w"] = round(c.watts / c.power_samples, 2)
            if c.rates:
                stable["avg_hashrate"] = round(c.rate / c.rates, 2)
            if c.source != "srbminer" and c.options["intent_id"] != "legacy":
                rec["stable"] = stable
                self.dirty = True
            c.event("verified", wall)

    def _observe(self, c, session, flight_id, events, now, wall):
        if c.inaccessible:
            return
        old_seen = c.seen
        c.observed, c.seen = {}, wall
        obs = oc_sensors.sample_gpu(self.backend(), c.index, c.uid)
        c.observed, c.seen = obs, wall
        if old_seen and not 0 < wall - old_seen <= 22:
            c.clear_window()
            c.losses = c.loaded = 0
        if c.driver and obs.get("driver_version", c.driver) != c.driver:
            self.block(c, "driver_changed")
            return
        c.driver = obs.get("driver_version", c.driver)
        for event in events:
            if event["at"] < c.since:
                continue
            pci = event.get("pci_bus_id")
            if pci and obs.get("pci_bus_id") and pci != obs["pci_bus_id"]:
                continue
            slot = event.get("pci_slot")
            if slot and obs.get("pci_bus_id") and slot != obs["pci_bus_id"].rsplit(".", 1)[0]:
                continue
            if not pci or not obs.get("pci_bus_id"):
                # An OS-wide reset cannot identify a failed board. Suspend
                # risky writes but never blame an individual GPU.
                self.block(c, "unattributed_reset")
            else:
                self.block(c, event["code"], inaccessible=event["code"] == "xid_79")
            return
        if c.cancelled:
            # Leave the power telemetry visible after TDR. The operator must
            # acknowledge this fault before any automatic adjustment resumes.
            return
        if c.session != session or not session:
            self._release(c)
            c.clear_window()
            c.loaded = c.losses = 0
            if c.pending:
                self.block(c, "delay_cancelled")
                return
            # A new miner must receive a new authorization before fan/power
            # writes. Continue showing drift for the existing target.
            if c.options["policy"]:
                c.options = {**c.options, "policy": {}}
                self._active(c)
            c.session = session
        state = _check_values(c.applied, obs)
        policy = c.options["policy"]
        loaded = obs.get("utilization_percent", 0) >= 10 and bool(session)
        c.loaded = c.loaded + 1 if loaded else 0
        c.losses = c.losses + 1 if state == "power_lost" else 0
        if session and c.source != "srbminer":
            self._fan(c, obs)
        if state in ("drift", "power_lost"):
            c.status = "drift"
            c.event(state, wall)
            c.clear_window()
            if c.pending:
                self.block(c, "delay_cancelled")
            elif (policy.get("recover_power") and c.losses >= 2 and session
                  and self._recoverable(c, obs) and self.authenticated):
                if self.records[c.uid].get("attempt") == c.options["intent_id"]:
                    self.block(c, "recovery_failed")
                else:
                    self.restore_power(c.uid, {"index": c.index, "power_limit_w": c.desired["power_limit_w"]},
                                       {**c.options, "manual": False})
            return
        if c.pending:
            elapsed = now - c.started
            delay = policy.get("delay_seconds", 0)
            if elapsed > delay + 120 or c.fan_disabled:
                self.block(c, "delay_timeout")
                return
            if (elapsed >= delay and state == "matched" and self.authenticated
                    and (not policy.get("wait_for_load") or c.loaded >= 2)):
                self._offset(c)
            return
        if state != "matched" or not loaded or c.fan_disabled:
            c.clear_window()
            c.status = "unknown" if state != "matched" or c.fan_disabled else "observing"
            return
        self._window(c, now, wall, flight_id)

    def tick(self):
        with self.lock:
            if self.stop.is_set() or not self.enabled:
                return
            self._load()
            self._bind_restored()
            now, wall = self.clock(), self.wall()
            due = [c for c in self.cards.values() if not c.inaccessible and c.next_due <= now]
            if not due:
                return
            events = oc_sensors.reset_events(self.last_event)
            self.last_event = wall
            session, flight_id = self._session()
            # Every event is considered for all cards, even out of phase.
            for c in list(self.cards.values()) if events else due:
                try:
                    self._observe(c, session, flight_id, events, now, wall)
                except GpuOcError as exc:
                    code = ("reset_required" if exc.reset_required else "gpu_lost"
                            if exc.hardware_fault else "identity_changed")
                    self.block(c, code, inaccessible=exc.hardware_fault)
                except (OSError, RuntimeError, ValueError, TypeError):
                    self.block(c, "fan_failed" if c.options["policy"].get("fan") else "failed")
                elapsed = now - c.started
                delay = c.options["policy"].get("delay_seconds", 0)
                deadlines = [s for s in (5, 15, 60, delay if c.pending else 0) if s > elapsed]
                c.next_due = c.started + min([elapsed + 10, *deadlines])
            self._publish()
            self._save()

    def _worker(self):
        while not self.stop.is_set():
            try:
                self.tick()
            except Exception as exc:
                LOG.warning("OC observation unavailable", extra={"error_type": type(exc).__name__})
                self.stop.wait(9)
            self.stop.wait(1)

    def start(self):
        if not self.enabled or self.thread is not None or self.stop.is_set():
            return
        self.authenticated = True
        self.thread = threading.Thread(target=self._worker, name="rigpilot-oc-monitor", daemon=True)
        self.thread.start()

    def close(self):
        self.stop.set()
        if self.thread is not None:
            self.thread.join(timeout=2)
        if self.lock.acquire(timeout=1):
            try:
                for c in self.cards.values():
                    try:
                        self._release(c)
                    except (RuntimeError, OSError):
                        LOG.warning("OC fan release failed", extra={"gpu_index": c.index})
            finally:
                self.lock.release()



class FlightPlan:
    """Prepare UUIDs early, write only between a verified stop and the new launch."""

    def __init__(self, manager: OcManager, plan: list[dict], document: Mapping):
        from .commands import _load_gpu_oc_state_record, _plan_gpu_oc_state_reset
        self.manager = manager
        self.plan = plan
        self.done = False
        self.previous = {}
        self.current = {}
        self.options = {}
        self.result = {}
        self.algorithm = ""
        if (not document or document.get("gpu_oc")
                or not (document.get("primary") or {}).get("miner_type")):
            raise RuntimeError("managed OC requires a flight without miner OC")
        if plan:
            from .managed_miners import leg_effective_resource
            gpu_legs = [leg for leg in (document.get("primary"), document.get("secondary"))
                        if leg and leg_effective_resource(leg) == "gpu"]
            if not gpu_legs or any(leg.get("device_indices") for leg in gpu_legs):
                raise RuntimeError("explicit miner GPU IDs cannot be treated as NVML indices")
            self.algorithm = str(gpu_legs[0].get("algorithm") or "")[:64]
        settings, devices, version = _load_gpu_oc_state_record(manager.config)
        if settings and version != 2:
            raise RuntimeError("OC requires previously verified GPU UUIDs")
        backend = manager.backend() if settings or plan else None
        if settings:
            previous = _plan_gpu_oc_state_reset(backend, settings, devices)
            if previous.deferred_devices:
                raise RuntimeError("OC cannot replace unavailable GPU bindings")
            self.previous = previous.resolved_devices
        for row in plan:
            uid, target, opts = row["expected_gpu_uuid"], row["setting"], row["oc_manager"]
            manager.preflight(uid, target, opts)
            self.options[uid] = opts
            self.current[uid] = baseline(target, opts)
        if any(uid in manager.records and manager.records[uid].get("blocked")
               for uid in self.previous):
            raise RuntimeError("automatic transition blocked by previous GPU fault")
        if self.current:
            # Preflight the full target, including offsets temporarily held at zero.
            backend.preflight_controls([
                {**row["setting"], "_expected_gpu_uuid": row["expected_gpu_uuid"]} for row in plan
            ])

    def _change(self, old, new):
        from .commands import _transition_gpu_oc, _persist_gpu_oc_transition
        if not old and not new:
            return {}
        backend = self.manager.backend()
        merged = {**old, **new}
        ids = {s["index"]: u for u, s in merged.items()}
        if len(ids) != len(merged):
            raise RuntimeError("ambiguous GPU mapping in launch")
        for uid, row in merged.items():
            backend.verify_device_uuid(row["index"], uid)
        previous, current = list(old.values()), list(new.values())
        result = _transition_gpu_oc(backend, previous, current, ids, config=self.manager.config)
        _persist_gpu_oc_transition(self.manager.config, current, new, previous, current, ids, result)
        return result

    def launch(self):
        self.manager.release()
        self.result = self._change(self.previous, self.current)
        self.done = True

    def commit(self):
        if not self.done:
            raise RuntimeError("managed miner skipped the OC launch checkpoint")
        self.manager.forget()
        session, _ = self.manager._session()
        reports = []
        for row in self.plan:
            uid = row["expected_gpu_uuid"]
            reports.append(self.manager.register(
                uid, row["setting"], row["oc_manager"], self.current[uid],
                algorithm=self.algorithm, session=session))
        self.done = False
        return {"source": "oc_manager", "vendor": "nvidia", "settings_count": len(reports),
                "states": reports, "operations": self.result.get("operations", [])}

    def rollback(self):
        if self.done:
            self.done = False
            self._change(self.current, self.previous)

