"""One trusted dispatch surface for every managed flight.

A route identifies a handler, never an arbitrary path or a module to import.
The versioned identity can be reconstructed locally from an existing flight;
no wire changes are needed for the original adapters.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from functools import lru_cache
import hashlib
import json
from typing import Any, Mapping

from .builtin import MINER_ADAPTERS
from .imported import validate_binding, spec_sha256
from .retired import is_retired_miner

CAPABILITY = "managed_mining.runtime.v1"
IMPORTED_RUNTIME = "builtin.imported.v1"


@dataclass(frozen=True)
class ExecutionRoute:
    miner_type: str
    runtime_id: str
    telemetry_id: str
    source: str
    adapter_id: str
    digest: str
    resource: str | None = None
    version: int = 1
    script_version: str | None = None

    def public(self) -> dict[str, Any]:
        identity = dict(version=self.version, miner_type=self.miner_type, source=self.source,
                        runtime_id=self.runtime_id, telemetry_id=self.telemetry_id,
                        adapter_id=self.adapter_id, digest=self.digest, resource=self.resource)
        if self.script_version is not None:
            identity["script_version"] = self.script_version
        return identity


@lru_cache(maxsize=16)
def _builtin_route(miner_type: str) -> ExecutionRoute:
    adapter = MINER_ADAPTERS.require(miner_type)
    # Only the static declaration contributes. Wallet, pool, operator and
    # runtime credentials cannot affect this public adapter identity.
    digest = hashlib.sha256(json.dumps(
        adapter.public_payload(), sort_keys=True, ensure_ascii=False, allow_nan=False,
        separators=(",", ":"),
    ).encode()).hexdigest()
    return ExecutionRoute(adapter.legacy_miner_type, adapter.runtime_id, adapter.telemetry_id,
                          "builtin", adapter.adapter_id, digest)


def route_for_type(miner_type: str) -> ExecutionRoute:
    if not isinstance(miner_type, str) or miner_type == "imported" or is_retired_miner(miner_type):
        raise ValueError("miner requires an active, fully bound adapter")
    return _builtin_route(miner_type)


def route_for_leg(leg: Mapping[str, Any]) -> ExecutionRoute:
    if not isinstance(leg, Mapping):
        raise ValueError("invalid managed miner leg")
    typ = leg.get("miner_type")
    extra = leg.get("extra_config", {})
    if not isinstance(extra, Mapping):
        raise ValueError("invalid managed miner configuration")
    if typ == "imported":
        if leg.get("execution_mode", "native") != "native":
            raise ValueError("imported miner must use native execution")
        spec = validate_binding(extra, leg.get("miner_package"), leg.get("algorithm"), leg.get("miner_profile"))
        # Pair validation owns the disjointness check. The per-role resolver also
        # runs on an independent job after it has been split from its sibling.
        indices = leg.get("device_indices", [])
        if indices != [] and not (spec["launch"].get("preset") == "srbminer"
                                  and spec["resource"] == "gpu" and isinstance(indices, list)
                                  and 1 <= len(indices) <= 32
                                  and all(type(i) is int and 0 <= i < 32 for i in indices)
                                  and len(set(indices)) == len(indices)):
            raise ValueError("invalid GPU selection for a script role")
        coin = leg.get("coin")
        if not isinstance(coin, str) or coin.upper() not in spec["coins"]:
            raise ValueError("flight coin does not match the script output")
        return ExecutionRoute("imported", IMPORTED_RUNTIME, "imported."+spec["telemetry"]["kind"]+".v1",
                              "imported", spec["id"], spec_sha256(spec), spec["resource"],
                              script_version=spec["script_version"])
    package = leg.get("miner_package")
    if ({"adapter", "adapter_sha256", "preset_options"}.intersection(extra)
            or str(leg.get("miner_profile", "")).startswith("imported-")
            or (isinstance(package, Mapping) and str(package.get("id", "")).startswith("imported-"))):
        raise ValueError("a script binding cannot fall back to a built-in miner")
    route = route_for_type(typ)
    adapter = MINER_ADAPTERS.require(typ)
    resource = adapter.algorithm_resource(leg.get("algorithm"), coin=leg.get("coin"),
                                          resource_kind=extra.get("resource_kind"))
    return replace(route, resource=resource)

