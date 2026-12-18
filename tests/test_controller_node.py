"""Only accepted device heartbeats determine the node shown in the console."""

import json
import re
import time
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from controller_test_support import auth, controller_settings_kwargs, create_user, login, portable_zip
from server import config
from server.config import Settings
from server.main import create_app


def _enroll_node_fixture(client, settings):
    token = login(client, settings.admin_username, settings.admin_password)
    issued = client.post(
        "/api/enrollment-tokens",
        headers=auth(token),
        json={"label": "node-test", "ttl_minutes": 30},
    )
    assert issued.status_code == 200
    enrolled = client.post(
        "/api/agent/enroll",
        headers={"Host": "enroll.example.test"},
        json={
            "enrollment_token": issued.json()["token"],
            "name": "test-node",
            "hostname": "test-node.example.test",
            "os_family": "linux",
            "agent_version": "0.8.65",
        },
    )
    assert enrolled.status_code == 201
    result = enrolled.json()
    return token, result["agent_id"], result["agent_secret"]


def _assert_node_in_both_views(client, token, agent_id, expected):
    # The operator may read through a different domain from the device.
    headers = {**auth(token), "Host": "console.example.test"}
    listing = client.get("/api/agents", headers=headers)
    detail = client.get(f"/api/agents/{agent_id}", headers=headers)
    assert listing.status_code == detail.status_code == 200
    row, = [item for item in listing.json() if item["id"] == agent_id]
    assert detail.json()["id"] == agent_id
    assert row["controller_node"] == detail.json()["controller_node"] == expected


def _node_heartbeat(client, host, agent_id, secret):
    return client.post(
        "/api/agent/heartbeat",
        headers={
            **auth(secret),
            "Host": host,
            "X-Agent-ID": agent_id,
            "X-Forwarded-Host": "untrusted.example.test",
        },
        json={
            "hostname": "test-node.example.test",
            "os_family": "linux",
            "agent_version": "0.8.65",
            "inventory": {
                "controller_node": "inventory.example.test",
                "_controller_node": "private.example.test",
            },
            "metrics": {"controller_node": "metrics.example.test"},
        },
    )


def test_controller_node_tracks_the_last_authenticated_heartbeat(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path), require_https_for_agents=True)
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        token, agent_id, secret = _enroll_node_fixture(client, settings)
        _assert_node_in_both_views(client, token, agent_id, None)

        first = _node_heartbeat(client, "PRIMARY.Example.Test:8443", agent_id, secret)
        assert first.status_code == 200 and not first.json().get("stale_heartbeat")
        _assert_node_in_both_views(client, token, agent_id, "primary.example.test")

        denied = _node_heartbeat(client, "spare.example.test", agent_id, "invalid-device-secret")
        assert denied.status_code == 401
        _assert_node_in_both_views(client, token, agent_id, "primary.example.test")

        switched = _node_heartbeat(client, "spare.example.test:443", agent_id, secret)
        assert switched.status_code == 200 and not switched.json().get("stale_heartbeat")
        _assert_node_in_both_views(client, token, agent_id, "spare.example.test")

    # A fresh process resets the receive clock. Replay an older receive time
    # without modifying the stored heartbeat timestamp or its node evidence.
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        _assert_node_in_both_views(client, token, agent_id, "spare.example.test")
        old_ns = time.time_ns() - 3_600_000_000_000
        with patch("server.main.time", wraps=time) as clock:
            clock.time_ns.return_value = old_ns
            stale = _node_heartbeat(client, "primary.example.test", agent_id, secret)
        assert stale.status_code == 200 and stale.json()["stale_heartbeat"] is True
        _assert_node_in_both_views(client, token, agent_id, "spare.example.test")


def test_legacy_agent_inventory_cannot_supply_a_controller_node(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path), require_https_for_agents=True)
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        token, agent_id, secret = _enroll_node_fixture(client, settings)
        # Old controllers accepted arbitrary inventory and metric keys. An
        # earlier report does not prove that this was the ingress hostname.
        legacy = json.dumps({
            "controller_node": "untrusted.example.test",
            "_controller_node": "untrusted.example.test",
            "_controller_heartbeat_host": "untrusted.example.test",
        })
        with client.app.state.db.connection() as db:
            db.execute(
                "UPDATE agents SET inventory_json=?, metrics_json=?, last_seen=enrolled_at WHERE id=?",
                (legacy, legacy, agent_id),
            )
        _assert_node_in_both_views(client, token, agent_id, None)
        assert _node_heartbeat(client, "primary.example.test", agent_id, secret).status_code == 200
        _assert_node_in_both_views(client, token, agent_id, "primary.example.test")


PRIMARY = "https://primary.example.test"
SPARE = "https://spare.example.test"
NODES = (PRIMARY, SPARE, "https://c.example.test", "https://d.example.test", "https://e.example.test")
CAPABILITY = "controller_node.switch.v1"
IPV4 = "https://203.0.113.34"
IP_CAPABILITY = "controller_node.ipv4.v1"
IP_AGENT = {"agent_version": "0.8.67", "capabilities": [CAPABILITY, IP_CAPABILITY]}
LATENCY = "controller_node.latency.v1"
LATENCY_AGENT = {"agent_version": "0.8.68", "capabilities": [CAPABILITY, IP_CAPABILITY, LATENCY]}


def test_controller_nodes_config(tmp_path, monkeypatch):
    monkeypatch.setenv("RIGPILOT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RIGPILOT_CONTROLLER_NODES", ", ".join(url.upper() + "/" for url in NODES))
    assert Settings.from_env().controller_nodes == NODES
    monkeypatch.setenv("RIGPILOT_CONTROLLER_NODES", "")
    assert Settings.from_env().controller_nodes == ()
    for invalid in (
        PRIMARY, f"{PRIMARY},{PRIMARY.upper()}/", f"{PRIMARY},",
        ",".join(f"https://n{i}.example.test" for i in range(11)),
        *(f"{PRIMARY},{url}" for url in (
            "http://spare.example.test", SPARE + ":443", SPARE + "/path",
            SPARE + "?", SPARE + "#", SPARE + ".", "https://user@spare.example.test",
            "https://127.0.0.1", "https://[::1]", "https://127.0x1", "https://app.localhost",
            "https://device.local", "https://foo", "https://-label.test",
            "https://bad-.test", "https://a..test", "https://exämple.test",
        )),
    ):
        monkeypatch.setenv("RIGPILOT_CONTROLLER_NODES", invalid)
        with pytest.raises(ValueError):
            Settings.from_env()


@pytest.fixture
def documentation_host(monkeypatch):
    # Simulate an allowed host and an unknown host in TEST-NET-3 for this in-process fixture only.
    address = config.ipaddress.IPv4Address(IPV4.split("//")[1])
    with pytest.raises(ValueError):
        config.controller_node_origin(IPV4)
    excluded = []
    for block in config._EXCLUDED_IPV4:
        if address in block:
            excluded.extend(block.address_exclude(config.ipaddress.IPv4Network(f"{address}/31")))
        else:
            excluded.append(block)
    monkeypatch.setattr(config, "_EXCLUDED_IPV4", tuple(excluded))


def test_public_ipv4_config_requires_canonical_https(tmp_path, monkeypatch, documentation_host):
    monkeypatch.setenv("RIGPILOT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RIGPILOT_CONTROLLER_NODES", f"{PRIMARY}, {IPV4.upper()}/, {SPARE}")
    assert Settings.from_env().controller_nodes == (PRIMARY, IPV4, SPARE)
    for target in (
        IPV4.upper() + "/", IPV4 + ".", IPV4 + ":443", IPV4 + "/path",
        IPV4 + "?", IPV4 + "#test", "https://user@203.0.113.34",
        "http://203.0.113.34", "https://[::ffff:203.0.113.34]",
        *(f"https://{host}" for host in (
            "0.10.20.30", "10.12.34.56", "100.64.0.1", "100.127.255.255", "127.1.2.3",
            "169.254.12.34", "172.16.0.1", "172.31.255.255", "192.0.0.9", "192.0.2.10",
            "192.88.99.2", "192.168.12.34", "198.18.0.1", "198.19.255.254",
            "198.51.100.100", "203.0.113.123", "224.0.0.1", "239.3.2.1", "240.0.0.1",
            "255.255.255.255", "203.0.113.256", "203.0.113", "203.0.113.034",
            "203.0x00.113.34", "203.0.113.0x22", "203.0.113.0x", "3405803810",
            "0xcb007122", "203.0.113.34.1", "a.012", "a.0x", "a.0xf",
        )),
    ):
        monkeypatch.setenv("RIGPILOT_CONTROLLER_NODES", f"{PRIMARY},{IPV4},{target}")
        with pytest.raises(ValueError):
            Settings.from_env()


class NodeDevice:
    def __init__(self, client, settings):
        self.client = client
        self.admin, self.agent_id, self.secret = _enroll_node_fixture(client, settings)
        self.path = f"/api/agents/{self.agent_id}/controller-node"
        self.latency_path = self.path + "/latency"

    def read(self):
        response = self.client.get(self.path, headers=auth(self.admin))
        assert response.status_code == 200
        assert "no-store" in response.headers["cache-control"]
        assert "proof" not in response.text and "identity" not in response.text
        return response.json()

    def request(self, url=SPARE, **extra):
        return self.client.post(self.path, headers=auth(self.admin), json={"url": url, **extra})

    def latency(self):
        response = self.client.get(self.latency_path, headers=auth(self.admin))
        assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
        assert set(response.json()) == {"id", "status", "results"}
        return response.json()

    def measure(self):
        return self.client.post(self.latency_path, headers=auth(self.admin), json={})

    def measured_beat(self, result=None, origin=PRIMARY, **overrides):
        inventory = {} if result is None else {"controller_node_latency_result": result}
        response = self.heartbeat(origin, **{**LATENCY_AGENT, "inventory": inventory, **overrides})
        assert response.status_code == 200
        return response.json()

    def heartbeat(self, origin=PRIMARY, result=None, **overrides):
        inventory = {"node_switch": {"url": SPARE}, "controller_node": SPARE}
        if result is not None:
            inventory["controller_node_result"] = result
        return self.client.post(
            origin + "/api/agent/heartbeat",
            headers={**auth(self.secret), "X-Agent-ID": self.agent_id,
                     "X-Forwarded-Host": "spare.example.test"},
            json={
                "hostname": "test-node.example.test", "os_family": "linux",
                "agent_version": "0.8.66", "capabilities": [CAPABILITY],
                "inventory": inventory, **overrides,
            },
        )

    def probe(self, request_id, origin=SPARE):
        return self.client.get(
            f"{origin}/api/agent/controller-node/probe/{request_id}",
            headers={"X-Forwarded-Host": "spare.example.test"},
        )

    def command(self):
        return self.client.post(f"/api/agents/{self.agent_id}/commands", headers=auth(self.admin),
                                json={"action": "collect_diagnostics"})


@pytest.fixture
def node(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path), controller_nodes=NODES)
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        yield NodeDevice(client, settings)


@pytest.fixture
def mixed_node(tmp_path, documentation_host):
    settings = Settings(**controller_settings_kwargs(tmp_path), controller_nodes=(PRIMARY, IPV4, SPARE))
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        yield NodeDevice(client, settings)


def test_ipv4_gate_preserves_legacy_domain_switches(mixed_node):
    node = mixed_node
    for attributes in (
        {"agent_version": "0.8.65"},
        {"agent_version": "0.8.66", "capabilities": [CAPABILITY, IP_CAPABILITY]},
        {"agent_version": "0.8.67"},
        {"agent_version": "0.8.67", "capabilities": [IP_CAPABILITY]},
        {**IP_AGENT, "agent_version": "0.8.67-rc1"},
    ):
        assert node.heartbeat(**attributes).status_code == 200
        assert node.request(IPV4).status_code == 409
        assert node.heartbeat(IPV4, **attributes).status_code == 200
        info = node.read()
        assert not info["supported"] and info["current"] == IPV4 and info["switch"] is None
        assert node.request(PRIMARY).status_code == 409
    _assert_node_in_both_views(node.client, node.admin, node.agent_id, "203.0.113.34")
    node.heartbeat()
    assert node.read() == {"current": PRIMARY, "nodes": [PRIMARY, IPV4, SPARE],
                           "online": True, "supported": True, "switch": None}
    assert node.request(IPV4).status_code == 409
    job = node.request(SPARE).json()["switch"]
    assert node.heartbeat().json()["node_switch"]["id"] == job["id"]
    assert node.probe(job["id"]).status_code == 200
    result = {"id": job["id"], "status": "succeeded"}
    assert node.heartbeat(SPARE, result).json()["node_switch_ack"] == result


def test_ipv4_switch_requires_allowed_target_and_current_capabilities(mixed_node):
    node = mixed_node
    node.heartbeat(**IP_AGENT)
    for role in ("operator", "viewer"):
        headers = auth(create_user(node.client, node.admin, f"ip-{role}", role))
        assert node.client.post(node.path, headers=headers, json={"url": IPV4}).status_code == 403
    for url in ("https://203.0.113.35", IPV4 + ":443", "https://127.0.0.1", "https://203.0.113.034"):
        assert node.request(url).status_code == 422
    assert node.read()["switch"] is None
    for source, target in ((PRIMARY, IPV4), (IPV4, SPARE)):
        assert node.read()["current"] == source
        job = node.request(target.upper() + "/").json()["switch"]
        # Losing capability after queueing must block offer, probe and commit.
        assert "node_switch" not in node.heartbeat(source).json()
        task = node.heartbeat(source, **IP_AGENT).json()["node_switch"]
        assert (task["id"], task["from_url"], task["url"]) == (job["id"], source, target)
        assert node.probe(job["id"], source).status_code == 404
        node.heartbeat(source, **{**IP_AGENT, "agent_version": "0.8.66"})
        assert node.probe(job["id"], target).status_code == 404
        node.heartbeat(source, **IP_AGENT)
        proof = node.probe(job["id"], target)
        assert proof.status_code == 200 and proof.json()["proof"] == task["proof"]
        result = {"id": job["id"], "status": "succeeded"}
        assert "node_switch_ack" not in node.heartbeat(target, result).json()
        assert node.read()["switch"]["status"] == "pending"
        assert node.heartbeat(target, result, **IP_AGENT).json()["node_switch_ack"] == result
        assert node.read()["switch"]["status"] == "succeeded"
        assert node.read()["current"] == target


def test_switch_requires_admin_known_origin_and_capable_idle_agent(node):
    assert node.read()["current"] is None
    assert node.client.get(node.path).status_code == 401
    assert node.request().status_code == 409
    for role in ("viewer", "operator"):
        headers = auth(create_user(node.client, node.admin, f"node-{role}", role))
        assert node.client.get(node.path, headers=headers).status_code == 200
        assert node.client.post(node.path, headers=headers, json={"url": SPARE}).status_code == 403
    for override in ({"agent_version": "0.8.65"}, {"capabilities": []}):
        assert node.heartbeat(**override).status_code == 200
        assert node.read()["supported"] is False
        assert node.request().status_code == 409
    for origin in ("https://unknown.example.test", "http://primary.example.test", PRIMARY + ":8443"):
        assert node.heartbeat(origin).status_code == 200
        assert node.request().status_code == 409
    assert node.heartbeat().status_code == 200
    assert node.request(PRIMARY).status_code == 409
    for url in ("https://unknown.example.test", SPARE + ":443", SPARE + "/other", None, 123):
        assert node.request(url).status_code == 422
    assert node.request(proof="injected").status_code == 422
    assert node.command().status_code == 201
    assert node.request().status_code == 409
    reply = node.heartbeat().json()
    assert reply["commands"][0]["action"] == "collect_diagnostics"
    assert "node_switch" not in reply and node.read()["switch"] is None


def test_switch_probe_and_ack_require_fresh_heartbeat_on_exact_origin(node):
    assert "node_switch" not in node.heartbeat().json()
    assert node.read() == {"nodes": list(NODES), "current": PRIMARY, "online": True,
                           "supported": True, "switch": None}
    created = node.request(SPARE.upper() + "/")
    assert created.status_code == 200 and created.json() == node.read()
    request_id = created.json()["switch"]["id"]
    assert re.fullmatch(r"[0-9a-f]{32}", request_id)
    assert created.json()["switch"] == {"id": request_id, "url": SPARE,
                                        "status": "pending", "reason": None}
    assert node.request().status_code == node.command().status_code == 409
    assert node.probe(request_id).status_code == 404
    assert "node_switch" not in node.heartbeat(NODES[2]).json()
    assert "node_switch" not in node.heartbeat(capabilities=[]).json()
    offer = node.heartbeat()
    assert "no-store" in offer.headers["cache-control"]
    task = offer.json()["node_switch"]
    assert task == {"id": request_id, "from_url": PRIMARY, "url": SPARE, "proof": task["proof"]}
    assert re.fullmatch("[0-9a-f]{64}", task["proof"])
    success = {"id": request_id, "status": "succeeded"}
    assert "node_switch_ack" not in node.heartbeat(SPARE, success).json()
    assert node.read()["switch"]["status"] == "pending"
    for origin in (PRIMARY, NODES[2], "http://spare.example.test", SPARE + ":8443"):
        assert node.probe(request_id, origin).status_code == 404
    probe = node.probe(request_id)
    assert probe.json() == {"id": request_id, "proof": task["proof"]}
    assert "no-store" in probe.headers["cache-control"]
    assert node.probe(request_id).status_code == 404
    for origin, result in (
        (PRIMARY, success), (SPARE, {**success, "id": "0" * 32}),
        (SPARE, {**success, "url": PRIMARY}),
        (SPARE, {"id": request_id, "status": "failed", "reason": "probe"}),
        (PRIMARY, {"id": request_id, "status": "failed", "reason": "untrusted"}),
    ):
        assert "node_switch_ack" not in node.heartbeat(origin, result).json()
        assert node.read()["switch"]["status"] == "pending"
    for _ in range(2):
        reply = node.heartbeat(SPARE, success).json()
        assert reply["node_switch_ack"] == success and "node_switch" not in reply
    assert node.read()["switch"]["status"] == "succeeded"
    assert node.read()["current"] == SPARE
    _assert_node_in_both_views(node.client, node.admin, node.agent_id, "spare.example.test")
    for path in ("/api/agents", f"/api/agents/{node.agent_id}"):
        response = node.client.get(path, headers=auth(node.admin))
        assert task["proof"] not in response.text and "controller_node_result" not in response.text
    with node.client.app.state.db.connection() as db:
        audits = db.execute("SELECT action,details_json FROM audit_logs WHERE action LIKE 'controller_node_switch_%' ORDER BY id").fetchall()
    assert [row["action"] for row in audits] == [
        "controller_node_switch_requested", "controller_node_switch_succeeded",
    ]
    assert all(task["proof"] not in row["details_json"] for row in audits)
    # Lost response or local persistence failure rolls a previously accepted
    # success back. Neither duplicate failures nor late successes revive it.
    failed = {"id": request_id, "status": "failed", "reason": "persist"}
    for _ in range(2):
        assert node.heartbeat(PRIMARY, failed).json()["node_switch_ack"] == {
            "id": request_id, "status": "failed",
        }
    assert "node_switch_ack" not in node.heartbeat(SPARE, success).json()
    assert node.read()["switch"]["status"] == "failed"
    assert node.read()["switch"]["reason"] == "persist"
    assert "node_switch" not in node.heartbeat().json()
    new_request = node.request(NODES[-1]).json()["switch"]
    assert new_request["id"] != request_id
    retry = node.heartbeat(PRIMARY, failed).json()
    assert "node_switch_ack" not in retry
    assert retry["node_switch"]["id"] == new_request["id"]


def test_expired_or_replaced_switch_cannot_commit(node):
    node.heartbeat()
    request_id = node.request().json()["switch"]["id"]
    assert node.heartbeat().json()["node_switch"]["id"] == request_id
    assert node.probe(request_id).status_code == 200
    key = "controller_node_switch:" + node.agent_id
    with node.client.app.state.db.connection() as db:
        db.execute("""UPDATE controller_preferences SET value=json_set(
                   value, '$.expires_at', '2001-01-01T00:00:00+00:00') WHERE key=?""", (key,))
    assert node.read()["switch"]["status"] == "expired"
    success = {"id": request_id, "status": "succeeded"}
    assert "node_switch_ack" not in node.heartbeat(SPARE, success).json()
    failed = {"id": request_id, "status": "failed", "reason": "heartbeat"}
    assert node.heartbeat(PRIMARY, failed).json()["node_switch_ack"]["status"] == "failed"
    assert node.read()["switch"]["status"] == "expired"
    request_id = node.request().json()["switch"]["id"]
    assert node.heartbeat().json()["node_switch"]["id"] == request_id
    with node.client.app.state.db.connection() as db:
        db.execute("UPDATE agents SET secret_hash=? WHERE id=?", ("0" * 64, node.agent_id))
    assert node.read()["switch"] is None
    assert node.probe(request_id).status_code == 404
    assert node.heartbeat(SPARE, {**success, "id": request_id}).status_code == 401


def test_switch_rejects_stale_heartbeat_and_disabled_device(node):
    node.heartbeat()
    request_id = node.request().json()["switch"]["id"]
    node.heartbeat()
    assert node.probe(request_id).status_code == 200
    with node.client.app.state.db.connection() as db:
        db.execute("UPDATE agents SET last_seen='2099-01-01T00:00:00+00:00' WHERE id=?", (node.agent_id,))
    result = {"id": request_id, "status": "succeeded"}
    stale = node.heartbeat(SPARE, result).json()
    assert stale["stale_heartbeat"] is True and "node_switch_ack" not in stale
    assert node.read()["switch"]["status"] == "pending"
    disabled = node.client.patch(f"/api/agents/{node.agent_id}", headers=auth(node.admin),
                                 json={"disabled": True})
    assert disabled.status_code == 200
    assert node.read()["switch"] is None
    assert node.request().status_code == 409
    assert node.heartbeat(SPARE, result).status_code == 401


def _samples(urls):
    return [{"url": url, "ms": i * 15, "error": None} for i, url in enumerate(urls)]


def _switch_before_local_commit(node):
    node.measured_beat()
    request_id = node.request().json()["switch"]["id"]
    assert node.measured_beat()["node_switch"]["id"] == request_id
    assert node.probe(request_id).status_code == 200
    success = {"id": request_id, "status": "succeeded"}
    assert node.heartbeat(SPARE, success, **LATENCY_AGENT).json()["node_switch_ack"] == success
    return {"id": request_id, "status": "failed", "reason": "persist"}


def test_previous_switch_rollback_fails_only_the_undelivered_successor(node):
    failure = _switch_before_local_commit(node)
    successor = node.request(NODES[2]).json()["switch"]
    for origin, result in (
        (NODES[3], failure), (PRIMARY, {**failure, "id": "0" * 32}),
        (PRIMARY, {**failure, "reason": "other"}), (PRIMARY, {**failure, "extra": 1}),
    ):
        assert "node_switch_ack" not in node.heartbeat(origin, result).json()
        assert node.read()["switch"] == successor
    for _ in range(2):
        rolled_back = node.heartbeat(PRIMARY, failure).json()
        assert rolled_back["node_switch_ack"] == {"id": failure["id"], "status": "failed"}
        assert "node_switch" not in rolled_back
        assert node.read()["switch"] == {**successor, "status": "failed", "reason": "heartbeat"}
    with node.client.app.state.db.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM audit_logs WHERE action='controller_node_switch_failed'").fetchone()[0] == 1
    assert node.probe(successor["id"], NODES[2]).status_code == 404
    assert node.command().status_code == 201


def test_previous_switch_receipt_cannot_cancel_a_delivered_successor(node):
    failure = _switch_before_local_commit(node)
    successor = node.request(NODES[2]).json()["switch"]
    assert node.heartbeat(SPARE).json()["node_switch"]["id"] == successor["id"]
    assert "node_switch_ack" not in node.heartbeat(PRIMARY, failure).json()
    assert node.read()["switch"] == successor
    assert node.probe(successor["id"], NODES[2]).status_code == 200
    success = {"id": successor["id"], "status": "succeeded"}
    assert node.heartbeat(NODES[2], success).json()["node_switch_ack"] == success


def test_switch_rollback_releases_latency_requested_at_uncommitted_origin(node):
    failure = _switch_before_local_commit(node)
    pending = node.measure().json()
    assert pending["status"] == "pending"
    assert node.heartbeat(PRIMARY, failure, **LATENCY_AGENT).json()["node_switch_ack"]["status"] == "failed"
    assert node.latency() == {"id": None, "status": "idle", "results": []}
    assert node.measure().json()["id"] != pending["id"]


def test_latency_results_not_shown_at_other_origin(node):
    node.measured_beat()
    pending = node.measure().json()
    assert node.measured_beat()["node_latency"]["id"] == pending["id"]
    result = {"id": pending["id"], "results": _samples(NODES)}
    assert node.measured_beat(result)["node_latency_ack"] == {"id": pending["id"]}
    assert node.latency() == {**result, "status": "succeeded"}
    node.measured_beat(origin=SPARE)
    assert node.latency() == {"id": None, "status": "idle", "results": []}


@pytest.mark.parametrize("command", ["single", "batch", "live"])
def test_accepted_command_interrupts_only_undelivered_latency(node, command):
    node.measured_beat()
    pending = node.measure().json()
    path = f"/api/agents/{node.agent_id}/commands"
    headers = auth(node.admin)
    # Rejection is not a cancellation, and a rejected batch member has no effect.
    assert node.client.post(path + "?live=true", headers=headers,
                            json={"action": "collect_diagnostics"}).status_code == 422
    assert node.latency() == pending
    if command == "batch":
        response = node.client.post(
            "/api/agents/commands/batch", headers=headers,
            json={"agent_ids": ["00000000-0000-4000-8000-000000000001", node.agent_id],
                  "action": "stop_mining"},
        )
        assert response.status_code == 201
        assert response.json()["accepted_count"] == response.json()["rejected_count"] == 1
        command_id = response.json()["accepted"][0]["id"]
    else:
        response = (node.client.post(path + "?live=true", headers=headers,
                                     json={"action": "collect_miner_logs"})
                    if command == "live" else node.command())
        assert response.status_code == 201
        command_id = response.json()["id"]
    assert node.latency() == {**pending, "status": "expired"}
    assert node.measure().status_code == 409
    beat = node.measured_beat()
    assert "node_latency" not in beat and [item["id"] for item in beat["commands"]] == [command_id]
    with node.client.app.state.db.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM audit_logs WHERE action='controller_node_latency_interrupted'").fetchone()[0] == 1


def test_delivered_latency_result_and_ordinary_command_share_heartbeat(node):
    node.measured_beat()
    pending = node.measure().json()
    assert node.measured_beat()["node_latency"]["id"] == pending["id"]
    command_id = node.command().json()["id"]
    assert node.latency() == pending
    result = {"id": pending["id"], "results": _samples(NODES)}
    beat = node.measured_beat(result)
    assert beat["node_latency_ack"] == {"id": pending["id"]}
    assert [item["id"] for item in beat["commands"]] == [command_id]
    assert node.latency() == {**result, "status": "succeeded"}


def test_timed_out_latency_not_reclassified_as_interrupted(node):
    node.measured_beat()
    pending = node.measure().json()
    with node.client.app.state.db.connection() as db:
        db.execute("""UPDATE controller_preferences SET value=json_set(
                   value,'$.expires_at','2000-01-01T00:00:00+00:00') WHERE key=?""",
                   ("controller_node_latency:" + node.agent_id,))
    assert node.command().status_code == 201
    assert node.latency() == {**pending, "status": "expired"}
    with node.client.app.state.db.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM audit_logs WHERE action='controller_node_latency_interrupted'").fetchone()[0] == 0


def test_latency_admin_configured_origin_and_online_capability_only(node):
    path = node.latency_path
    idle = {"id": None, "status": "idle", "results": []}
    assert node.client.get(path).status_code == 401
    assert node.client.post(path, json={}).status_code == 401
    assert node.measure().status_code == 409
    assert "node_latency" not in node.measured_beat()
    for role in ("operator", "viewer"):
        headers = auth(create_user(node.client, node.admin, f"latency-{role}", role))
        assert node.client.get(path, headers=headers).status_code == 403
        assert node.client.post(path, headers=headers, json={}).status_code == 403
    admin = auth(node.admin)
    for invalid in ({"urls": list(NODES)}, {"url": "https://127.0.0.1"}, {"port": 443},
                    {"id": "a" * 32}, {"command": "invalid"}):
        assert node.client.post(path, headers=admin, json=invalid).status_code == 422
    assert node.client.post(path + "?url=test", headers=admin, json={}).status_code == 422
    for change in (IP_AGENT, {"agent_version": "0.8.67"}, {"agent_version": "0.8.68-beta"},
                   {"capabilities": []}, {"capabilities": [CAPABILITY, IP_CAPABILITY]}):
        node.measured_beat(**change)
        assert node.measure().status_code == 409
    for source in ("https://foreign.example.test", PRIMARY + ":8443", "http://primary.example.test"):
        node.measured_beat(origin=source)
        assert node.measure().status_code == 409
    node.measured_beat()
    with node.client.app.state.db.connection() as db:
        db.execute("UPDATE agents SET last_seen='2000-01-01T00:00:00+00:00' WHERE id=?", (node.agent_id,))
    assert node.measure().status_code == 409
    assert node.latency() == idle
    assert "node_latency" not in node.measured_beat()


def test_latency_single_delivery_and_idempotent_result_with_no_inventory_leak(mixed_node):
    node = mixed_node
    assert "node_latency" not in node.measured_beat(origin=IPV4)
    original = node.read()
    request = node.measure()
    assert request.status_code == 200 and "no-store" in request.headers["cache-control"]
    key = request.json()["id"]
    assert re.fullmatch(r"[a-f0-9]{32}", key)
    pending = {"id": key, "status": "pending", "results": []}
    assert request.json() == node.latency() == pending
    assert node.measure().status_code == 409
    assert node.request(PRIMARY).status_code == 409
    assert "node_latency" not in node.measured_beat(origin=SPARE)
    assert "node_latency" not in node.measured_beat(origin=IPV4, capabilities=[])
    urls = [PRIMARY, IPV4, SPARE]
    offer = node.measured_beat(origin=IPV4)
    assert offer["node_latency"] == {"id": key, "urls": urls}
    assert offer["commands"] == [] and "node_switch" not in offer
    for _ in range(3):
        assert node.latency() == pending
        assert "node_latency" not in node.measured_beat(origin=IPV4)
    samples = [{"url": PRIMARY, "ms": 60_000, "error": None},
               {"url": IPV4, "ms": 0, "error": None},
               {"url": SPARE, "ms": None, "error": "tls"}]
    reply = {"id": key, "results": samples}
    inventory = {"controller_node_latency_result": reply, "node_latency": {},
                 "node_latency_ack": {"id": key}}
    for _ in range(2):
        heartbeat = node.measured_beat(origin=IPV4, inventory=inventory, metrics=inventory)
        assert heartbeat["node_latency_ack"] == {"id": key}
        assert "node_latency" not in heartbeat
        assert node.latency() == {**reply, "status": "succeeded"}
        assert node.read() == original
    altered = {**reply, "results": _samples(urls)}
    assert "node_latency_ack" not in node.measured_beat(altered, IPV4)
    assert node.latency()["results"] == samples
    assert node.measure().status_code == 429
    with node.client.app.state.db.connection() as db:
        audits = db.execute("SELECT action FROM audit_logs WHERE action LIKE 'controller_node_latency_%' ORDER BY id")
        assert [r["action"] for r in audits] == [
            "controller_node_latency_requested", "controller_node_latency_completed",
        ]
        assert db.execute("SELECT COUNT(*) FROM commands").fetchone()[0] == 0
        for row in db.execute("SELECT inventory_json,metrics_json FROM agents WHERE id=?", (node.agent_id,)):
            assert all("node_latency" not in field and key not in field for field in row)
        assert all("node_latency" not in r[0] for r in db.execute("SELECT metrics_json FROM telemetry"))
    assert node.request(PRIMARY).status_code == 200


def test_latency_rejects_partial_forged_or_reordered_reports(node):
    node.measured_beat()
    pending = node.measure().json()
    key = pending["id"]
    values = _samples(NODES)
    valid = {"id": key, "results": values}
    premature = node.measured_beat(valid)
    assert "node_latency_ack" not in premature and "node_latency" not in premature
    assert node.measured_beat()["node_latency"]["id"] == key
    assert "node_latency_ack" not in node.measured_beat(valid, SPARE)
    assert "node_latency_ack" not in node.measured_beat(valid, agent_version="0.8.67")
    assert "node_latency_ack" not in node.measured_beat(valid, capabilities=[])
    for invalid in (
        {"id": "1" * 32, "results": values}, {"id": key}, {**valid, "extra": 1},
        {"id": key, "results": None}, {"id": key, "results": values[::-1]},
        {"id": key, "results": values[:-1]}, {"id": key, "results": [*values, values[0]]},
        *({"id": key, "results": [{**values[0], **bad}, *values[1:]]} for bad in (
            {"url": SPARE}, {"url": PRIMARY + "/"}, {"url": "https://untrusted.example.test"},
            {"ms": True}, {"ms": "1"}, {"ms": 2.5}, {"ms": -1}, {"ms": 60001},
            {"error": "timeout"}, {"ms": None, "error": "raw error"},
            {"ms": None}, {"metadata": "unexpected"},
        )),
    ):
        result = node.measured_beat(invalid)
        assert "node_latency" not in result and "node_latency_ack" not in result
        assert node.latency() == pending
    errors = ["timeout", "tls", "connect", "invalid", "http"]
    all_failed = [{"url": url, "ms": None, "error": err} for url, err in zip(NODES, errors)]
    complete = node.measured_beat({"id": key, "results": all_failed})
    assert complete["node_latency_ack"] == {"id": key}
    assert node.latency() == {"id": key, "status": "succeeded", "results": all_failed}


def test_latency_stale_heartbeats_expiry_and_identity_fencing(node):
    node.measured_beat()
    request_id = node.measure().json()["id"]
    offer = node.measured_beat()
    assert offer["node_latency"]["id"] == request_id
    result = {"id": request_id, "results": _samples(NODES)}
    with node.client.app.state.db.connection() as db:
        last = db.execute("SELECT last_seen FROM agents WHERE id=?", (node.agent_id,)).fetchone()[0]
        db.execute("UPDATE agents SET last_seen='2099-01-01T00:00:00+00:00' WHERE id=?", (node.agent_id,))
    stale = node.measured_beat(result)
    assert stale["stale_heartbeat"] and "node_latency_ack" not in stale
    assert node.latency()["status"] == "pending"
    key = "controller_node_latency:" + node.agent_id
    with node.client.app.state.db.connection() as db:
        db.execute("UPDATE agents SET last_seen=? WHERE id=?", (last, node.agent_id))
        db.execute("""UPDATE controller_preferences SET value=json_set(
                   value,'$.expires_at','2000-01-01T00:00:00+00:00') WHERE key=?""", (key,))
    assert node.latency() == {"id": request_id, "status": "expired", "results": []}
    assert "node_latency_ack" not in node.measured_beat(result)
    assert "node_latency" not in node.measured_beat()
    new_id = node.measure().json()["id"]
    assert new_id != request_id
    assert node.measured_beat()["node_latency"]["id"] == new_id
    assert "node_latency_ack" not in node.measured_beat(result)
    with node.client.app.state.db.connection() as db:
        db.execute("UPDATE agents SET secret_hash=? WHERE id=?", ("0" * 64, node.agent_id))
    assert node.latency() == {"id": None, "status": "idle", "results": []}
    assert node.heartbeat(**LATENCY_AGENT).status_code == 401


def test_latency_switch_and_command_conflicts_do_not_issue_background_probes(node):
    node.measured_beat()
    assert node.command().status_code == 201
    assert node.measure().status_code == 409
    assert "node_latency" not in node.measured_beat()
    assert node.latency()["status"] == "idle"


def test_latency_preserves_existing_switch_and_clears_on_disable(node):
    node.measured_beat()
    assert node.request().status_code == 200
    assert node.measure().status_code == 409
    reply = node.measured_beat()
    assert "node_switch" in reply and "node_latency" not in reply
    path = f"/api/agents/{node.agent_id}"
    assert node.client.patch(path, headers=auth(node.admin), json={"disabled": True}).status_code == 200
    assert node.client.patch(path, headers=auth(node.admin), json={"disabled": False}).status_code == 200
    node.measured_beat()
    assert node.measure().status_code == 200
    assert node.client.patch(path, headers=auth(node.admin), json={"disabled": True}).status_code == 200
    assert node.latency()["status"] == "idle"
    assert node.measure().status_code == 409


def test_latency_blocks_update_deployment_on_same_device(node):
    node.measured_beat()
    assert node.measure().status_code == 200
    release = node.client.post(
        "/api/agent-releases/upload",
        headers={**auth(node.admin), "Content-Type": "application/zip"},
        params={"version": "0.8.69", "platform": "windows", "architecture": "x86_64",
                "file_name": "RigPilotAgent-0.8.69-Windows-x64-Portable.zip"},
        content=portable_zip(version="0.8.69"),
    )
    assert release.status_code == 201
    update = node.client.post(
        "/api/agent-releases/" + release.json()["id"] + "/deploy",
        headers=auth(node.admin), json={"agent_id": node.agent_id},
    )
    assert update.status_code == 409 and "延迟" in update.json()["detail"]
