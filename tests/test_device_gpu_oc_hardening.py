"""Regression coverage for GPU OC ownership, memory clocks and retry deadlines."""

from datetime import datetime, timedelta
import json

import pytest

from test_device_gpu_oc import (
    apply_payload, auth, desired_oc, enroll, gpu_heartbeat, gpu_inventory_heartbeat,
    gpu_oc_replay_case, gpu_oc_success_result, login, mining_status, post_result,
)
from test_flight_gpu_oc import client, srb_payload, wallet


def cards():
    return [
        {
            "name": f"NVIDIA GeForce RTX {model}",
            "vendor": "nvidia",
            "index": index,
            "uuid": f"GPU-oc-{index}",
            "oc_capabilities": ["memory_clock_lock_mhz", "power_limit_w"],
            "supported_memory_clocks_mhz": clocks,
        }
        for index, model, clocks in [(0, "5060 Ti", [810, 405]), (1, "5080", [810, 7001])]
    ]


def test_memory_clock_preflight_is_per_card_and_atomic(client):
    token = login(client)
    aid, secret = enroll(client, token)
    gpus = cards()
    gpu_inventory_heartbeat(client, aid, secret, gpus).raise_for_status()
    url = f"/api/agents/{aid}/gpu-oc"
    response = client.post(f"{url}/batch-apply", headers=auth(token), json={
        "vendor": "nvidia", "gpu_uuids": [g["uuid"] for g in gpus],
        "setting": {"memory_clock_lock_mhz": 405},
    })
    assert response.status_code == 409 and "GPU 1" in response.json()["detail"]
    assert not desired_oc(client, token, aid)
    assert not gpu_inventory_heartbeat(client, aid, secret, gpus).json()["commands"]

    def apply(**fields):
        return client.post(f"{url}/apply", headers=auth(token), json={
            "vendor": "nvidia", "gpu_uuid": gpus[0]["uuid"], "setting": {"index": 0, **fields},
        })

    assert apply(memory_clock_lock_mhz=801).status_code == 409
    assert apply(memory_clock_lock_mhz=405).status_code == 201
    # A different driver reports fewer clocks. Unrelated edits and explicit
    # removal must remain available even for a previously saved value.
    gpus[0]["supported_memory_clocks_mhz"] = [810]
    for fields in ({"power_limit_w": 150}, {"memory_clock_lock_mhz": None}):
        command, = gpu_inventory_heartbeat(client, aid, secret, gpus).json()["commands"]
        post_result(client, aid, secret, command["id"], gpu_oc_command=command).raise_for_status()
        assert apply(**fields).status_code == 201
    assert desired_oc(client, token, aid)[0]["setting"] == {"index": 0, "power_limit_w": 150}


@pytest.mark.parametrize("unknown", [None, [], [True, 810], [810, 810], [810, 50000]])
def test_untrustworthy_clock_list_does_not_invent_a_limit(client, unknown):
    token = login(client)
    aid, secret = enroll(client, token)
    gpu = {**cards()[0], "supported_memory_clocks_mhz": unknown}
    gpu_inventory_heartbeat(client, aid, secret, [gpu]).raise_for_status()
    response = client.post(f"/api/agents/{aid}/gpu-oc/apply", headers=auth(token), json={
        "vendor": "nvidia", "gpu_uuid": gpu["uuid"],
        "setting": {"index": 0, "memory_clock_lock_mhz": 405},
    })
    assert response.status_code == 201, response.text


def test_repeated_failure_backs_off_by_intent_across_launch_and_manual_save(client):
    token, aid, secret, command = gpu_oc_replay_case(client)
    uid = command["payload"]["expected_gpu_uuid"]

    def heartbeat():
        return gpu_heartbeat(client, aid, secret, version="0.8.47").json()["commands"]

    def retries(db):
        return json.loads(db.execute("SELECT gpu_oc_retry_json FROM agents WHERE id=?", (aid,)).fetchone()[0])

    for failures, delay in enumerate((0, 30, 60, 120, 240, 480, 900, 900), 1):
        post_result(client, aid, secret, command["id"], status="failed").raise_for_status()
        with client.app.state.db.connection() as db:
            state = retries(db)
            end = db.execute("SELECT finished_at FROM commands WHERE id=?", (command["id"],)).fetchone()[0]
            assert datetime.fromisoformat(state[uid]["not_before"]) == (
                datetime.fromisoformat(end) + timedelta(seconds=delay)
            )
        if delay:
            assert not heartbeat()
            assert not heartbeat()
        if failures == 8:
            break
        if delay:
            with client.app.state.db.connection() as db:
                state[uid]["not_before"] = end
                db.execute("UPDATE agents SET gpu_oc_retry_json=? WHERE id=?", (json.dumps(state), aid))
        command, = heartbeat()

    restart = client.post(f"/api/agents/{aid}/commands", headers=auth(token),
                          json={"action": "restart_mining", "payload": {}})
    restart.raise_for_status()
    assert heartbeat()[0]["id"] == restart.json()["id"]
    post_result(client, aid, secret, restart.json()["id"], result={"restarted": True}).raise_for_status()
    assert not heartbeat()
    # A fresh manual save of the exact same values is a different intent.
    response = client.post(f"/api/agents/{aid}/gpu-oc/apply", headers=auth(token), json=apply_payload())
    response.raise_for_status()
    with client.app.state.db.connection() as db:
        assert retries(db) == {}
    fresh, = heartbeat()
    assert fresh["id"] == response.json()["id"]
    post_result(client, aid, secret, fresh["id"], gpu_oc_command=fresh).raise_for_status()
    assert not heartbeat()


@pytest.mark.parametrize("mode", ["legacy-model", "legacy-pci", "no-match", "resolved"])
def test_active_flight_owns_only_matched_cards_until_successful_handoff(client, mode):
    token = login(client)
    aid, secret = enroll(client, token, version="0.8.64")
    gpus = cards()
    if mode in {"no-match", "resolved"}:
        # The SRB selection may include only one of two identical boards.
        gpus[1]["name"] = gpus[0]["name"]

    def heartbeat():
        response = client.post(
            "/api/agent/heartbeat",
            headers={"X-Agent-ID": aid, "Authorization": f"Bearer {secret}"},
            json={
                "hostname": "gpu-rig.local", "os_family": "windows", "agent_version": "0.8.64",
                "capabilities": ["managed_mining.dual_process.v1"],
                "metrics": {"mining_status": mining_status(), "gpus": gpus},
            },
        )
        response.raise_for_status()
        return response.json()["commands"]

    url = f"/api/agents/{aid}"
    uids = [gpu["uuid"] for gpu in gpus]
    batch = {"vendor": "nvidia", "gpu_uuids": uids, "setting": {"power_limit_w": 150}}
    assert not heartbeat()
    client.post(f"{url}/gpu-oc/batch-apply", headers=auth(token), json=batch).raise_for_status()
    for command in heartbeat():
        post_result(client, aid, secret, command["id"], gpu_oc_command=command).raise_for_status()
    original = desired_oc(client, token, aid)
    assert len(original) == 2
    document = srb_payload(wallet(client, token, "ETC")["id"])
    document["device_indices"] = []
    document["gpu_oc"]["settings"] = [{"model_match": "5060 ti", "memory_clock_lock_mhz": 810}]
    if mode == "legacy-pci":
        document["device_indices"] = [1]
        document["gpu_oc"]["settings"] = [{"index": 1, "memory_clock_lock_mhz": 810}]
        gpus[0]["pci_bus_id"] = "00000000:07:00.0"
        gpus[1]["pci_bus_id"] = "00000000:08:00.0"

    def launch(sheet, ok=True):
        created = client.post("/api/flight-sheets", headers=auth(token), json=sheet)
        created.raise_for_status()
        response = client.post(f"{url}/flight-sheets/{created.json()['id']}/apply", headers=auth(token))
        response.raise_for_status()
        apply, = heartbeat()
        assert apply["id"] == response.json()["id"]
        result = {"flight_sheet_id": created.json()["id"]}
        if sheet.get("gpu_oc"):
            result["gpu_oc"] = {"source": "srbminer_cli"}
            if mode in {"no-match", "resolved"}:
                result["gpu_oc"]["resolved_gpu_uuids"] = [] if mode == "no-match" else [uids[0]]
            elif mode == "legacy-pci":
                result["managed_miner"] = {"gpu_mapping": [
                    {"vendor": "nvidia", "miner_id": 1, "pci_bus_id": "0000:07:00.0"},
                ]}
        post_result(client, aid, secret, apply["id"], status="succeeded" if ok else "failed",
                    result=result).raise_for_status()
        return heartbeat()

    followups = launch(document)
    expected = uids if mode == "no-match" else uids[1:]
    assert client.get(url, headers=auth(token)).json()["flight_gpu_oc_uuids"] == (
        [] if mode == "no-match" else [uids[0]]
    )
    assert {c["payload"]["expected_gpu_uuid"] for c in followups} == set(expected)
    for command in followups:
        result = gpu_oc_success_result(command)
        result.update(write_attempted=False, unchanged=[{"index": command["payload"]["settings"][0]["index"],
                                                         "fields": ["power_limit_w"]}])
        post_result(client, aid, secret, command["id"], result=result).raise_for_status()
    assert not heartbeat()
    if mode != "no-match":
        assert not launch({**document, "name": "Failed switch", "gpu_oc": None}, ok=False)
        for method, path, params in [
            ("POST", "apply", {"json": {"vendor": "nvidia", "gpu_uuid": uids[0],
                                        "setting": {"index": 0, "power_limit_w": 160}}}),
            ("POST", "batch-apply", {"json": batch}),
            ("POST", "batch-clear", {"json": {"vendor": "nvidia", "gpu_uuids": uids}}),
            ("DELETE", "0", {"params": {"gpu_uuid": uids[0]}}),
        ]:
            conflict = client.request(method, f"{url}/gpu-oc/{path}", headers=auth(token), **params)
            assert conflict.status_code == 409 and "飞行表" in conflict.json()["detail"]
        assert not heartbeat()
    assert desired_oc(client, token, aid) == original
    resumed = launch({**document, "name": "OC handoff", "gpu_oc": None})
    assert {c["payload"]["expected_gpu_uuid"] for c in resumed} == set(uids)
    assert client.get(url, headers=auth(token)).json()["flight_gpu_oc_uuids"] == []


def test_pre_upgrade_flight_blocks_queued_and_dispatched_overrides(client):
    token, aid, secret, command = gpu_oc_replay_case(client)
    # No new unbound profile can be created through the public command route.
    legacy = {"gpu_profile_id": "standalone-profile", "name": "legacy", "vendor": "nvidia",
              "settings": [{"index": 2, "power_limit_w": 120}]}
    response = client.post(f"/api/agents/{aid}/commands", headers=auth(token), json={
        "action": "apply_gpu_profile", "payload": legacy,
    })
    assert response.status_code == 422
    with client.app.state.db.connection() as db:
        # Simulate an old queue and a migrated controller with no stored receipt.
        db.execute("UPDATE agents SET flight_gpu_oc_scope_json=NULL WHERE id=?", (aid,))
        db.execute(
            """INSERT INTO commands(id,agent_id,action,status,payload_json,created_by,created_at,expires_at)
               SELECT 'old-full-profile',agent_id,action,'queued',?,created_by,created_at,expires_at
               FROM commands WHERE id=?""", (json.dumps(legacy), command["id"]),
        )
    report = {**mining_status(), "gpu_oc_profiles": [{
        "source": "srbminer_cli", "settings": [{"model_match": "5080", "power_limit_w": 175}],
    }]}
    response = client.post(
        "/api/agent/heartbeat", headers={"X-Agent-ID": aid, "Authorization": f"Bearer {secret}"},
        json={"hostname": "gpu-rig.local", "os_family": "windows", "agent_version": "0.8.47",
              "inventory": {"mining_status": report}, "metrics": {"gpus": [{
                  "index": 2, "name": "NVIDIA RTX 5080", "uuid": "GPU-5080-stable-uuid",
              }]}},
    )
    assert response.json()["commands"] == []
    with client.app.state.db.connection() as db:
        statuses = dict(db.execute("SELECT id,status FROM commands WHERE agent_id=?", (aid,)))
    assert statuses["old-full-profile"] == "cancelled"
    assert statuses[command["id"]] == "dispatched"
    # A command already in flight may still send its bound receipt.
    post_result(client, aid, secret, command["id"], gpu_oc_command=command).raise_for_status()
