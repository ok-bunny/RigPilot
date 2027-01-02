"""Pure, bounded telemetry normalization shared by preview and native execution.

The caller, never the adapter, vouches for process identity, sample time and
GPU inventory. Profiles only describe literal selectors. There are no runtime
imports, eval, template expansion, file names or miner-provided regular expressions.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
import json
import math
import re

SAMPLE_LIMITS = {"http_json": 256 * 1024, "pearl_log": 512 * 1024, "hive_json": 128 * 1024}
_UNITS = {p + "H/s": 1000 ** n for n, p in enumerate(("", "k", "M", "G", "T", "P", "E"))}
_ROLES = ("primary", "secondary")
_ALGORITHM = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_./+-]{0,63}")
_SEGMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,47}")
_DEVICE = re.compile(r"gpu[_-]?([0-9]{1,2})", re.I)
_ANSI = re.compile(r"\x1b\[[0-?]{0,32}[ -/]{0,8}[@-~]")
_PF_COINS = {
    "pearlhash": ("pearl", "prl"), "quantus": ("qtc", "quantus"),
    "tenrai": ("trai",), "proxima": ("prox",),
}
_PROGRESS = re.compile(r"\bevent=large\.progress(\.device)?(?=\s|$)", re.I)
_PF_HEADER = re.compile(r"(?:^|\s)event=device\.table(?=\s|$)", re.I)
_PF_SESSION = re.compile(r"(?:^|\s)event=pkg\.session\.start(?=\s|$)", re.I)
_PF_ALGORITHM = re.compile(r'(?:^|\s)algorithm=(?:"([a-z0-9_]+)"|([a-z0-9_]+))(?=\s|$)', re.I)
_PF_TABLE_COUNT = re.compile(r"(?:^|\s)count=([0-9]{1,2})(?=\s|$)")
_PF_PCI = re.compile(r'(?:^|\s)pci_buses="([^"]{1,2048})"(?=\s|$)')
_PF_TABLE_RATE = re.compile(r"([0-9]{1,20}(?:\.[0-9]{1,16})?)\s*([KMGTPE])(?:H?/s)?", re.I)
_PF_STAMP = re.compile(r"^\[([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2})")
_DEVICE_ID = re.compile(r"\bdevice=([0-9]{1,2})\b", re.I)
_RATE_TEXT = r"([0-9]{1,20}(?:\.[0-9]{1,16})?)\s*([KMGTPE]?)H?/s"
_LOG_RATE = re.compile(r'\bproof_per_sec="' + _RATE_TEXT + '"', re.I)
_INLINE = re.compile(r"(?:^|:\s*)" + _RATE_TEXT + r"\s*$", re.I)
_BUCKET = re.compile(r'\bdevices="\[([^"\r\n]*)\]"', re.I)
_TOTAL = re.compile(
    r"\|\s*TOTAL\s*\|[^|]{0,32}\|[^|]{0,32}\|\s*"
    r"([0-9]{1,16})\s*/\s*([0-9]{1,16})\s*/\s*([0-9]{1,16})\s*\|\s*"
    r"([0-9]{1,16})\s*/\s*([0-9]{1,16})\s*\(\s*([0-9]{1,16})\s*\)\s*\|", re.I,
)
_HEADER = re.compile(r"\bProof\s+S\s*/\s*R\s*/\s*D\b", re.I)


def _require(ok, message="invalid telemetry profile"):
    if not ok:
        raise ValueError(message)


def _text(raw, limit):
    _require(type(raw) in (bytes, str) and len(raw) <= limit, "sample size or type")
    try:
        text = raw.decode("utf-8-sig") if isinstance(raw, bytes) else raw
        _require(len(text.encode("utf-8")) <= limit and "\x00" not in text, "invalid sample")
        return text
    except UnicodeError:
        raise ValueError("invalid UTF-8") from None


def _unique(pairs):
    obj = dict(pairs)
    _require(len(obj) == len(pairs), "duplicate JSON member")
    return obj


def _json(text):
    try:
        value = json.loads(text, object_pairs_hook=_unique)
    except (ValueError, RecursionError, OverflowError):
        raise ValueError("invalid or duplicate JSON") from None
    # Cap nesting and fan-out before following any configured selectors.
    stack = [(value, 0)]
    while stack:
        node, depth = stack.pop()
        _require(depth <= 16, "JSON nesting limit")
        if isinstance(node, (list, dict)):
            _require(len(node) <= 1024, "JSON collection limit")
            stack.extend((v, depth + 1) for v in (node.values() if isinstance(node, dict) else node))
        elif isinstance(node, float):
            _require(math.isfinite(node), "non-finite number")
    return value


def _path(name):
    _require(type(name) is str and 0 < len(name) <= 192)
    parts = name.split(".")
    _require(len(parts) <= 8 and all(_SEGMENT.fullmatch(s) for s in parts))


def _algorithm(name):
    _require(type(name) is str and _ALGORITHM.fullmatch(name), "invalid algorithm")
    return name.lower()


def validate_profile(p: dict) -> dict:
    """Validate a v1 JSON/log descriptor and return its original wire shape."""
    _require(type(p) is dict and type(p.get("version")) is int and p["version"] == 1)
    _require(type(p.get("source")) is str and p["source"] in ("http_json", "pearl_log"))
    _require(type(p.get("max_age")) is int and 1 <= p["max_age"] <= 300)
    base = {"version", "source", "max_age", "algorithm"}
    if p["source"] == "pearl_log":
        _require(p.keys() == base and type(p["algorithm"]) is str and p["algorithm"] in _PF_COINS)
        return p
    _require(p.keys() <= base | {"algorithm_path", "rows", "unit", "rates", "shares", "devices"})
    _require(("algorithm" in p) != ("algorithm_path" in p))
    if "algorithm" in p:
        _algorithm(p["algorithm"])
    else:
        _path(p["algorithm_path"])
        # Algorithm is the only non-numeric miner attribute ever emitted.
        _require(p["algorithm_path"].rsplit(".", 1)[-1] in
                 {"name", "algo", "algorithm", "algo_name", "algorithm_name"})
    if "rows" in p:
        _path(p["rows"])
    _require(type(p.get("unit")) is str and p["unit"] in _UNITS)
    _require(type(p.get("rates")) is list and 1 <= len(p["rates"]) <= 4)
    for name in p["rates"]:
        _path(name)
    if "shares" in p:
        shares = p["shares"]
        _require(type(shares) is dict and set(shares) in (
            {"accepted", "rejected"}, {"accepted", "total"}))
        for name in shares.values():
            _path(name)
    if "devices" in p:
        devices = p["devices"]
        _require(type(devices) is dict)
        _require((devices.get("kind") == "bus_rates" and
                  set(devices) == {"kind", "path", "bus", "rates"} and
                  "rows" in p and "algorithm_path" in p) or
                 (devices.get("kind") == "gpu_keys" and set(devices) == {"kind", "path"}) or
                 (devices.get("kind") == "array" and
                  {"kind", "path", "id", "rate"} <= set(devices) <=
                  {"kind", "path", "id", "rate", "uuid", "pci"}))
        for key in devices.keys() - {"kind"}:
            _path(devices[key])
    return p


def _get(node, path):
    for token in path.split("."):
        if type(node) is dict:
            node = node.get(token)
        elif type(node) is list and token.isdigit() and len(token) <= 3 and int(token) < len(node):
            node = node[int(token)]
        else:
            return None
    return node


def _hps(value, unit):
    if value is None:
        return None
    _require(type(value) in (int, float, Decimal) and 0 <= value <= 10**30, "invalid rate")
    result = Decimal(str(value)) * _UNITS[unit]
    _require(result <= 10**30, "rate overflow")
    return int(result) if result == int(result) else float(result)


def _counter(v):
    _require(type(v) is int and 0 <= v < 2**53, "invalid counter")
    return v


def _shares(row, mapping):
    if not mapping:
        return None
    values = {k: _get(row, v) for k, v in mapping.items()}
    if None in values.values():
        return None
    accepted = _counter(values["accepted"])
    rejected = (_counter(values["total"]) - accepted if "total" in values
                else _counter(values["rejected"]))
    return {"accepted": accepted, "rejected": _counter(rejected)}


def _gpu_id(value):
    _require(type(value) is int and 0 <= value < 64, "invalid GPU index")
    return value


def _devices(row, p):
    if "devices" not in p:
        return {}
    spec = p["devices"]
    data = _get(row, spec["path"])
    if data is None:
        return {}
    out = {}
    if spec["kind"] == "gpu_keys":
        _require(type(data) is dict and len(data) <= 65, "invalid GPU object")
        pairs = ((int(m[1]), v) for key, v in data.items() if (m := _DEVICE.fullmatch(key)))
    else:
        _require(type(data) is list and len(data) <= 64, "invalid GPU array")
        pairs = ((_get(v, spec["id"]), _get(v, spec["rate"])) for v in data)
    for key, raw in pairs:
        _require(_gpu_id(key) not in out, "ambiguous miner index")
        out[key] = _hps(raw, p["unit"])
    return out


def _bus_rates(data, row, p, inventory):
    """Pair one rate vector with its own device list, never with host order."""
    spec = p["devices"]
    cards = _get(data, spec["path"])
    values = _get(row, spec["rates"])
    if values is None:
        return {}, {}
    _require(type(values) is list and len(values) <= 64, "invalid GPU rates")
    rates = {i: _hps(value, p["unit"]) for i, value in enumerate(values)}
    if (type(cards) is not list or len(cards) != len(values)
            or not all(type(card) is dict for card in cards)):
        return rates, {}
    buses = [_get(card, spec["bus"]) for card in cards]
    mapped = _map_buses(buses, inventory)
    return rates, dict(enumerate(mapped)) if mapped is not None else {}


def _json_rows(p, text, inventory, *, check_xmrig_variant=False):
    data = _json(text)
    _require(type(data) is dict, "expected JSON object")
    items = _get(data, p["rows"]) if "rows" in p else [data]
    if items is None:
        return
    _require(type(items) is list and len(items) <= 2, "expected at most two algorithm rows")
    bus_rates = p.get("devices", {}).get("kind") == "bus_rates"
    if bus_rates:
        _require(len(items) == 1 and _counter(data.get("num_algos", 1)) == 1,
                 "expected one active algorithm")
    for item in items:
        _require(type(item) is dict, "invalid algorithm row")
        name = p["algorithm"] if "algorithm" in p else _get(item, p["algorithm_path"])
        if check_xmrig_variant and "algo" in item and _algorithm(item["algo"]) != name:
            # Pool negotiation must not attribute a different algorithm's
            # measurements to this flight. A missing label is not a rate.
            yield None, None, None, {}, None, None
            continue
        if name is None:
            # An unidentifiable first slot must not promote the second slot.
            yield None, None, None, {}, None, None
            continue
        # Never replace a measured zero with a historical moving average.
        rate = next((v for path in p["rates"] if (v := _get(item, path)) is not None), None)
        if bus_rates:
            devices, mapping = _bus_rates(data, item, p, inventory)
        else:
            devices = _devices(item, p)
            mapping = _identity_map(item, p.get("devices", {}), inventory) if devices else None
        yield (_algorithm(name), _hps(rate, p["unit"]), _shares(item, p.get("shares")),
               devices, None, mapping)


def _rate(match):
    if not match:
        return None
    prefix = match[2].upper()
    return _hps(Decimal(match[1]), ("k" if prefix == "K" else prefix) + "H/s")


def pf_log_boundary(line: str, algorithm: str) -> str | None:
    """Authoritative PF table, package session start, or the older PRL progress format."""
    _require(len(line) <= 8192, "PF log line too long")
    line = _ANSI.sub("", line)
    if _PF_SESSION.search(line):
        return "session"
    if _PF_HEADER.search(line):
        return "table"
    if algorithm == "pearlhash":
        event = _PROGRESS.search(line)
        if event and not event[1]:
            return "progress"
    return None


def _table_gpu_map(banner, devices, inventory):
    """Use complete PCI identities only. An array position does not prove ownership."""
    mappings = _PF_PCI.findall(banner)
    if len(mappings) != 1:
        return {}
    cards = _host_cards(inventory)
    by_pci = {pci: index for index, (_, pci) in cards.items() if pci is not None}
    result = {}
    entries = mappings[0].split(",")
    if len(entries) != len(devices):
        return {}
    for item in entries:
        ordinal, sep, address = item.strip().partition("=")
        if not sep or not re.fullmatch("[0-9]{1,2}", ordinal):
            return {}
        index, pci = int(ordinal), _pci(address)
        if (index not in devices or index in result or not pci or pci not in by_pci
                or by_pci[pci] in result.values()):
            return {}
        result[index] = by_pci[pci]
    return result


def _pf_table_rate(value):
    if value == "--":
        return 0
    match = _PF_TABLE_RATE.fullmatch(value)
    _require(match is not None, "invalid PF table rate")
    return _rate(match)


def _pf_counters(labels, cells):
    shares = proofs = None
    for label, value in zip(labels, cells):
        if label.startswith("Share A/R/D") or label.startswith("Share S/A/R/D"):
            values = value.split("/")
            sard = label.startswith("Share S/A/R/D")
            _require(len(values) == (4 if sard else 3) and all(
                re.fullmatch("[0-9]{1,16}", v.strip()) for v in values), "invalid PF shares")
            counts = [_counter(int(v)) for v in values]
            accepted, rejected, _dropped = counts[-3:]
            _require(shares is None, "ambiguous PF share counters")
            shares = {"accepted":accepted, "rejected":rejected}
        elif label.startswith("Proof S/R/D"):
            match = re.fullmatch(r"([0-9]{1,16})\s*/\s*([0-9]{1,16})\s*/\s*([0-9]{1,16})", value)
            _require(match and proofs is None, "invalid PF proof counters")
            proofs = {key:_counter(int(v)) for key,v in zip(("s","r","d"),match.groups())}
        elif label.startswith("Pool A/R"):
            match = re.fullmatch(r"([0-9]{1,16})\s*/\s*([0-9]{1,16})(?:\s*\(\s*([0-9]{1,16})\s*\))?", value)
            _require(match and shares is None, "invalid PF pool counters")
            shares = {"accepted":_counter(int(match[1])), "rejected":_counter(int(match[2]))}
            if match[3] is not None:
                shares["stale"] = _counter(int(match[3]))
    return shares, proofs


def _pf_table(profile, lines, inventory, now):
    # PF 2.4.x table-stats.sh names the columns by header, not by position.
    banner = lines[0]
    named = _PF_ALGORITHM.findall(banner)
    if "algorithm=" in banner.casefold():
        _require(len(named) == 1, "invalid PF algorithm banner")
    algorithm = "".join(named[0]).lower() if named else "pearlhash"
    if algorithm != profile["algorithm"]:
        yield None, None, None, {}, None, None
        return
    count = _PF_TABLE_COUNT.findall(banner)
    _require(len(count) == 1 and 1 <= int(count[0]) <= 64, "invalid PF table size")
    stamp = _PF_STAMP.match(banner)
    if stamp:
        try:
            parsed = datetime.strptime(stamp[1], "%Y-%m-%d %H:%M:%S").timestamp()
        except (ValueError, OSError, OverflowError):
            raise ValueError("invalid PF table time") from None
        if not 0 <= now-parsed <= min(150,profile["max_age"]):
            return
    labels = None
    devices = {}
    for line in lines[1:]:
        line = line.strip()
        if not line.startswith("|") or not line.endswith("|"):
            continue
        fields = [c.strip() for c in line[1:-1].split("|")]
        _require(len(fields) <= 64, "oversized PF table row")
        if fields and fields[0] == "#":
            _require(labels is None and fields.count("Hashrate")==1, "invalid PF table header")
            labels = fields
            h = labels.index("Hashrate")
            continue
        if not labels:
            continue
        if fields and re.fullmatch("[0-9]{1,2}", fields[0]):
            key = _gpu_id(int(fields[0]))
            _require(len(fields)==len(labels) and key not in devices, "ambiguous PF device row")
            devices[key] = _pf_table_rate(fields[h])
        elif len(fields)>1 and fields[1] == "TOTAL":
            if len(fields)!=len(labels) or len(devices)!=int(count[0]):
                return
            shares, proofs = _pf_counters(labels, fields)
            yield (algorithm, _pf_table_rate(fields[h]), shares, devices,
                   proofs if algorithm=="pearlhash" else None, _table_gpu_map(banner,devices,inventory))
            return


def _pearl_rows(p, text, inventory, now):
    raw = text.splitlines()
    _require(len(raw) <= 4096 and all(len(line) <= 8192 for line in raw), "log bounds")
    lines = [_ANSI.sub("", line) for line in raw]
    for i in range(len(lines)-1,-1,-1):
        kind = pf_log_boundary(lines[i], p["algorithm"])
        if kind == "session":
            return
        if kind == "table":
            yield from _pf_table(p, lines[i:], inventory, now)
            return
        if kind == "progress":
            lines = lines[i:]
            break
    if p["algorithm"] != "pearlhash":
        return
    total = shares = proofs = None
    devices = {}
    for line in lines:
        if _HEADER.search(line) or re.search(r"\|\s*TOTAL\s*\|", line, re.I):
            shares = proofs = None
            match = _TOTAL.search(line)
            if match:
                s, r, d, good, bad, stale = (_counter(int(v)) for v in match.groups())
                shares = {"accepted": good, "rejected": bad, "stale": stale}
                proofs = {"s": s, "r": r, "d": d}
        progress = _PROGRESS.search(line)
        if not progress:
            continue
        rate = _rate(_LOG_RATE.search(line))
        if progress[1]:
            device = _DEVICE_ID.search(line)
            if device:
                devices[_gpu_id(int(device[1]))] = rate
        else:
            total, devices = rate, {}
            bucket = _BUCKET.search(line)
            if bucket:
                parts = bucket[1].split(",")
                _require(len(parts) <= 64, "too many devices")
                devices = {i: _rate(_INLINE.search(part.strip())) for i, part in enumerate(parts)}
    yield p["algorithm"], total, shares, devices, proofs, None


def normalize(profile: dict, raw: bytes | str, *, sampled_at: float, now: float,
              gpu_index_map: dict[int, int] | None = None, roles: dict[str, str] | None = None,
              process_verified: bool = True, inventory: list[dict] | None = None,
              check_xmrig_variant: bool = False) -> dict:
    """Convert a single synthetic or trusted session sample into RigPilot detail rows."""
    p = validate_profile(profile)
    text = _text(raw, SAMPLE_LIMITS[p["source"]])
    for t in (sampled_at, now):
        _require(type(t) in (int, float) and 0 <= t < 10**11, "invalid timestamp")
    _require(type(process_verified) is bool, "invalid process status")
    if not process_verified:
        return {"status": "unverified", "hashrate_details": []}
    if not 0 <= now - sampled_at <= p["max_age"]:
        return {"status": "stale", "hashrate_details": []}
    mapping = {} if gpu_index_map is None else gpu_index_map
    _require(type(mapping) is dict and len(mapping) <= 64, "invalid mapping")
    _require(all(_gpu_id(i) >= 0 and _gpu_id(j) >= 0 for i, j in mapping.items())
             and len(set(mapping.values())) == len(mapping), "ambiguous GPU mapping")
    bindings = {}
    if roles is not None:
        _require(type(roles) is dict and len(roles) <= 2, "invalid roles")
        for name, role in roles.items():
            key = _algorithm(name)
            _require(key not in bindings and role in _ROLES and role not in bindings.values(), "ambiguous roles")
            bindings[key] = role

    details = []
    unmatched = False
    seen = set()
    rows = (_json_rows(p, text, inventory, check_xmrig_variant=check_xmrig_variant)
            if p["source"] == "http_json" else _pearl_rows(p, text, inventory, now))
    warnings = set()
    for slot, (algorithm, rate, shares, devices, proofs, resolved) in enumerate(rows):
        if algorithm is None:
            unmatched = True
            continue
        _require(algorithm not in seen, "ambiguous algorithm")
        seen.add(algorithm)
        role = bindings.get(algorithm) if roles is not None else _ROLES[slot]
        if not role:
            unmatched = True
            continue
        # Missing or contradictory identities must never fall back to ordinal position.
        indices = mapping if resolved is None else resolved
        if resolved is not None and mapping and mapping != resolved:
            indices = {}
        gpus = sorted((indices[i], value) for i, value in devices.items()
                      if i in indices and value is not None)
        if any(i not in indices for i in devices):
            warnings.add("ambiguous_gpu_mapping")
        if rate is None and not shares and not gpus:
            continue
        detail = {"role": role, "algorithm": algorithm, "hashrate": rate,
                  "hashrate_unit": "H/s" if rate is not None else None, "shares": shares}
        if gpus:
            detail["gpu_hashrates"] = [
                {"index": index, "hashrate": value, "hashrate_unit": "H/s"} for index, value in gpus
            ]
        if proofs:
            detail["proofs"] = proofs
        details.append(detail)
    details.sort(key=lambda row: _ROLES.index(row["role"]))
    return {"status": "ok" if details else "unmatched" if unmatched else "no_data",
            "hashrate_details": details, "warnings": sorted(warnings)}


_PCI = re.compile(r"([0-9a-fA-F]{4}|[0-9a-fA-F]{8}):([0-9a-fA-F]{2}):([01][0-9a-fA-F])\.([0-7])")
_UUID = re.compile(r"GPU-[A-Za-z0-9-]{1,100}", re.ASCII | re.I)


def _pci(value):
    match = _PCI.fullmatch(value) if type(value) is str else None
    if not match or int(match[1], 16) > 0xffff:
        return None
    return tuple(int(x, 16) for x in match.groups())


def _host_cards(inventory):
    """Index only a complete, unambiguous host inventory. Never infer card order."""
    if type(inventory) is not list or not 1 <= len(inventory) <= 32:
        return {}
    cards = {}
    uuids, addresses = set(), set()
    for row in inventory:
        if type(row) is not dict or row.get("identity_status", "verified") != "verified":
            return {}
        index, uid = row.get("index"), row.get("uuid")
        pci = _pci(row.get("pci_bus_id"))
        if (type(index) is not int or not 0 <= index < 32 or index in cards
                or type(uid) is not str or not _UUID.fullmatch(uid)
                or uid.lower() in uuids or (pci is not None and pci in addresses)):
            return {}
        cards[index] = (uid.lower(), pci)
        uuids.add(uid.lower())
        addresses.add(pci)
    return cards


def _identity_map(row, spec, inventory):
    """Return None only for profiles which need a separate trusted index map."""
    if "uuid" not in spec and "pci" not in spec:
        return None
    cards = _host_cards(inventory)
    if not cards:
        return {}
    resolved = {}
    for item in _get(row, spec["path"]):
        candidates = set(cards)
        if "uuid" in spec:
            uid = _get(item, spec["uuid"])
            if type(uid) is not str or not _UUID.fullmatch(uid):
                return {}
            candidates.intersection_update(index for index, (s, _) in cards.items() if uid.lower() == s)
        if "pci" in spec:
            pci = _pci(_get(item, spec["pci"]))
            if not pci:
                return {}
            candidates.intersection_update(index for index, (_, p) in cards.items() if pci == p)
        if len(candidates) != 1:
            return {}
        host = candidates.pop()
        if host in resolved.values():
            return {}
        resolved[_get(item, spec["id"])] = host
    return resolved


def _map_buses(buses, inventory):
    # Hive statistics use decimal bus numbers, omitting domain and function.
    if (type(buses) is not list or any(type(b) is not int or not 0 <= b <= 255 for b in buses)
            or len(set(buses)) != len(buses)):
        return None
    slots = {}
    for index, (_, pci) in _host_cards(inventory).items():
        if pci is None:
            return None
        slots[pci[1]] = index if pci[1] not in slots else None
    if any(slots.get(b) is None for b in buses):
        return None
    return [slots[b] for b in buses]


def _hive_rate(value, unit):
    if type(value) is str and re.fullmatch(r"[0-9]{1,32}(?:\.[0-9]{1,16})?", value):
        value = Decimal(value)
    return _hps(value, unit)


def decode_hive(raw: bytes | str, *, sampled_at: float, now: float, process_verified=False,
                inventory=None, role="primary", max_age=45) -> dict:
    """Normalize Hive statistics *data* only. Do not run h-stats.sh."""
    def out(status, detail=None, warnings=None):
        return {"status": status, "hashrate_details": [] if detail is None else [detail],
                "warnings": warnings or []}
    if process_verified is not True:
        return out("unverified")
    for t in (sampled_at, now):
        _require(type(t) in (int, float) and 0 <= t < 10**11, "invalid timestamp")
    _require(type(max_age) is int and 1 <= max_age <= 300 and role in _ROLES, "invalid context")
    if not 0 <= now - sampled_at <= max_age:
        return out("stale")
    src = _json(_text(raw, SAMPLE_LIMITS["hive_json"]))
    _require(type(src) is dict, "invalid stats")
    stats = src.get("stats", src)
    if type(stats) is str:
        stats = _json(_text(stats, SAMPLE_LIMITS["hive_json"]))
    _require(type(stats) is dict, "invalid stats")
    _require(not {"hs2", "algo2", "hs_units2"}.intersection(stats), "split algorithms first")
    algorithm = _algorithm(stats.get("algo"))
    units = {u.replace("/", "").lower(): u for u in _UNITS}
    unit = stats.get("hs_units", "khs")
    _require(type(unit) is str and unit.casefold() in units, "unknown hashrate unit")
    values = stats.get("hs", [])
    _require(type(values) is list and len(values) <= 32, "invalid rate array")
    rates = [_hive_rate(v, units[unit.casefold()]) for v in values]
    total = _hive_rate(src.get("khs"), "kH/s")
    warnings = []
    if rates and None not in rates:
        summed = sum(rates)
        if total is None:
            total = _hps(summed, "H/s")
        elif not math.isclose(total, summed, rel_tol=0.01, abs_tol=0.001):
            warnings.append("summary_device_disagreement")
    elif rates:
        warnings.append("incomplete_device_rates")
    if total is None:
        return out("no_data", warnings=warnings)
    detail = {"role": role, "algorithm": algorithm, "hashrate": total,
              "hashrate_unit": "H/s", "shares": None}
    ar = stats.get("ar")
    if ar is not None:
        _require(type(ar) is list and 2 <= len(ar) <= 8, "invalid shares")
        detail["shares"] = {"accepted": _counter(ar[0]), "rejected": _counter(ar[1])}
    if rates and not warnings:
        index = _map_buses(stats.get("bus_numbers"), inventory)
        if index is None or len(index) != len(rates):
            warnings.append("ambiguous_gpu_mapping")
        else:
            detail["gpu_hashrates"] = [
                {"index": idx, "hashrate": rate, "hashrate_unit": "H/s"}
                for idx, rate in zip(index, rates)
            ]
    return out("ok", detail, warnings)
