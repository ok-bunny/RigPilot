"""Exercise the actual HTTP client and runtime with synthetic, in-memory transports."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import replace
from pathlib import Path
import threading
import time

import pytest
import requests

from agent import controller_nodes as nodes
from agent.client import ControllerRequestError, ProtocolError, RigPilotClient
from agent.config import AgentConfig
from agent.miner_packages import controller_package_download_url
from agent.runtime import AgentRuntime
from agent.state import AgentState, save_state


SOURCE = "https://first.example.test"
TARGET = "https://next.example.test"
IP_NODE = "https://192.0.2.34"
ID = "a" * 32
PROOF = "d" * 64
HOST = {"hostname": "synthetic", "os_family": "linux", "platform": "fixture",
        "inventory": {}, "metrics": {}, "ip_addresses": []}
SUCCESS = {"id": ID, "status": "succeeded"}
FAILURE = {"id": ID, "status": "failed"}


def offer(target=TARGET, source=SOURCE, request_id=ID):
    return {"id": request_id, "from_url": source, "url": target, "proof": PROOF}


def reply(**fields):
    return {"commands": [], **fields}


class SyntheticController:
    def __init__(self, tmp_path, monkeypatch):
        self.config = AgentConfig(server_url=SOURCE, state_file=tmp_path / "state.json",
                                  ca_bundle="synthetic-ca.pem")
        self.state = AgentState.new("demo", "fixture-only-secret")
        self.client = RigPilotClient(self.config)
        self.client.session.cookies.set("cookie", "source-only")
        self.calls = []
        self.response = reply()
        self.challenge = {"id": ID, "proof": PROOF}
        self.probe_status = 200
        self.status = 200
        self.health = {}

        def send(session, request, **options):
            body = json.loads(request.body) if request.body else None
            self.calls.append((request, body, options, session.trust_env))
            anonymous = "/controller-node/probe/" in request.url
            response = requests.Response()
            response.request = request
            response.url = request.url
            response.status_code = self.probe_status if anonymous else self.status
            data = self.challenge if anonymous else self.response
            if request.url.endswith("/api/health"):
                origin = request.url.removesuffix("/api/health")
                response.status_code, data = self.health[origin]
            if isinstance(data, BaseException):
                raise data
            response._content = data if isinstance(data, bytes) else json.dumps(data).encode()
            response._content_consumed = True
            return response

        monkeypatch.setattr(requests.Session, "send", send)

    def send(self, data, host=HOST):
        self.response = data
        return self.client.heartbeat(self.state, host)

    @property
    def beats(self):
        return [(req.url.removesuffix("/api/agent/heartbeat"), body["inventory"].get(nodes.RESULT_KEY))
                for req, body, _, _ in self.calls if req.url.endswith("/api/agent/heartbeat")]

    def restart(self):
        self.client = RigPilotClient(self.config)


@pytest.fixture
def wire(tmp_path, monkeypatch):
    return SyntheticController(tmp_path, monkeypatch)


@pytest.mark.parametrize("bad", [
    "", None, 42, {}, "http://node.test", "https://local", "https://n.local",
    "https://n.localhost", "https://[::1]", "https://127.0.0.1", "https://127.1",
    "https://0177.0x1", "https://node.0x1", "https://node.01", "https://node.test:443",
    "https://user@node.test", "https://node.test/path", "https://node.test//",
    "https://node.test?", "https://node.test#bad", "https://node.test.",
    " https://node.test", "https://node.test\t", "https://-node.test",
    "https://x-.test", "https://a..test", "https://a_b.test", "https://a。test",
    "https://node.test\\other", "https://node%2etest", "https://" + "x" * 64 + ".test",
    "https://192.0.2.034", "https://192.0.2", "https://192.0.2.0x22",
    "https://192.0.2.0x", "https://0xc0000222", "https://3221226018",
    "https://192.0.2.256", "https://192.0.2.34.", "https://[::ffff:192.0.2.34]",
    IP_NODE + ":443", IP_NODE + "/api", IP_NODE + "//", IP_NODE + "?x", IP_NODE + "#x",
    "https://x@192.0.2.34", "http://192.0.2.34",
])
def test_noncanonical_origins_are_rejected_before_probing(bad):
    assert nodes.node_origin(bad) is None


@pytest.mark.parametrize("host", [
    "0.0.0.0", "0.1.2.3", "10.255.255.255", "100.64.0.0", "100.127.255.255",
    "127.1.2.3", "169.254.169.254", "172.16.0.0", "172.31.255.255", "192.0.0.9",
    "192.0.2.1", "192.88.99.1", "192.168.0.1", "198.18.0.0", "198.19.255.255",
    "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.255.255.255", "240.0.0.2",
    "255.255.255.255",
])
def test_special_addresses_are_rejected_before_any_probe(wire, host):
    target = "https://" + host
    assert nodes.node_origin(target) is None
    wire.send(reply(node_switch=offer(target)))
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="invalid"))
    assert len(wire.calls) == 2


@pytest.fixture
def simulated_ipv4(wire, monkeypatch):
    """Treat TEST-NET-1 as routable only behind the in-memory HTTP transport."""
    assert nodes.node_origin(IP_NODE) is None
    monkeypatch.setattr(nodes, "_EXCLUDED_IPV4", tuple(
        network for network in nodes._EXCLUDED_IPV4 if str(network) != "192.0.2.0/24"
    ))


@pytest.mark.parametrize("base,target", [(IP_NODE, TARGET), (SOURCE, IP_NODE)])
def test_public_ipv4_switch_and_restart_in_both_directions(wire, simulated_ipv4, base, target):
    wire.config = replace(wire.config, server_url=base)
    wire.restart()
    wire.send(reply(node_switch=offer(target.upper() + "/", base)))
    assert wire.client.config.server_url == base
    wire.send(reply(node_switch_ack=SUCCESS))
    assert wire.client.config.server_url == target
    wire.restart()
    wire.send(reply())
    assert wire.beats == [(base, None), (target, SUCCESS), (target, None)]
    for request, body, opts, _ in wire.calls:
        assert opts["verify"] == wire.config.ca_bundle and not opts["allow_redirects"]
        if request.method == "GET":
            assert request.url == target + "/api/agent/controller-node/probe/" + ID
            assert not {"authorization", "x-agent-id"} & {key.lower() for key in request.headers}
        else:
            assert body["capabilities"][-3:] == list(nodes.NODE_CAPABILITIES)


def test_ipv4_certificate_error_keeps_previous_origin(wire, simulated_ipv4):
    wire.challenge = requests.exceptions.SSLError("synthetic IP SAN mismatch")
    wire.send(reply(node_switch=offer(IP_NODE)))
    wire.send(reply())
    wire.restart()
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats == [(SOURCE, None)] + [(SOURCE, dict(FAILURE, reason="probe"))] * 2
    assert all(req.method == "GET" for req, *_ in wire.calls if req.url.startswith(IP_NODE))


def test_full_capability_list_reserves_switch_and_latency_slots(wire):
    raw = [*nodes.NODE_CAPABILITIES] + [f"cap{i}" for i in range(64)]
    wire.send(reply(), dict(HOST, inventory={"_heartbeat_capabilities": raw}))
    sent = wire.calls[0][1]["capabilities"]
    assert sent == [f"cap{i}" for i in range(61)] + list(nodes.NODE_CAPABILITIES)


def test_five_nodes_require_explicit_offers_proof_and_target_ack(wire):
    current = SOURCE
    for i in range(1, 6):
        target = f"https://node-{i}.example.test"
        request_id = f"{i:032x}"
        wire.challenge = {"id": request_id, "proof": PROOF}
        wire.send(reply(node_switch=offer(target.upper() + "/", current, request_id)))
        assert wire.client.config.server_url == current
        w = {"id": request_id, "status": "succeeded"}
        assert wire.send(reply(node_switch_ack=w)) == []
        assert wire.beats[-2:] == [(current, None), (target, w)]
        assert wire.client.config.server_url == target
        wire.restart()
        wire.send(reply())
        assert wire.beats[-1] == (target, None)
        current = target

    probes = [call for call in wire.calls if call[0].method == "GET"]
    assert len(probes) == 5
    for req, body, options, trust_env in wire.calls:
        assert options["allow_redirects"] is False and options["verify"] == wire.config.ca_bundle
        assert trust_env is False
        if req.method == "GET":
            assert "/api/agent/controller-node/probe/" in req.url
            assert options["timeout"] <= 4 and not body
            assert not {"authorization", "cookie", "x-agent-id"} & {k.lower() for k in req.headers}
            assert PROOF not in req.url + str(req.headers)
        else:
            assert req.headers["X-Agent-ID"] == wire.state.agent_id
            assert req.headers["Authorization"] == "Bearer " + wire.state.agent_secret
            assert nodes.CAPABILITY in body["capabilities"]
    assert wire.config.server_url == SOURCE and not wire.config.state_file.exists()
    saved = wire.client.nodes.path
    assert wire.state.agent_secret not in saved.read_text() and PROOF not in saved.read_text()
    if os.name != "nt":
        assert saved.stat().st_mode & 0o777 == 0o600
    # A replay after returning to the initial node must still be ignored.
    wire.challenge = {"id": ID, "proof": PROOF}
    wire.send(reply(node_switch=offer(SOURCE, current)))
    wire.send(reply(node_switch_ack=SUCCESS))
    wire.restart()
    wire.send(reply(node_switch=offer(request_id=f"{1:032x}")))
    wire.send(reply())
    assert wire.beats[-1] == (SOURCE, None)
    assert sum(req.method == "GET" for req, *_ in wire.calls) == 6


@pytest.mark.parametrize("bad", [
    offer("http://bad.test"), offer(SOURCE), offer(source=TARGET),
    dict(offer(), proof="x" * 64), dict(offer(), extra=True),
])
def test_malformed_offers_report_invalid_without_contacting_target(wire, bad):
    wire.send(reply(node_switch=bad))
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="invalid"))
    assert len(wire.calls) == 2


@pytest.mark.parametrize("status,challenge", [
    (302, {"id": ID, "proof": PROOF}), (404, {}), (200, b"bad JSON"),
    (200, {"id": ID, "proof": "f" * 64}), (200, {"id": "b" * 32, "proof": PROOF}),
    (200, b"x" * 1025), (200, requests.exceptions.SSLError("synthetic")),
])
def test_failed_probe_never_sends_target_credentials_and_failure_is_retried(wire, status, challenge):
    wire.probe_status, wire.challenge = status, challenge
    wire.send(reply(node_switch=offer()))
    wire.send(reply())
    wire.restart()
    wire.send(reply(node_switch_ack=FAILURE))
    wire.send(reply())
    assert wire.beats == [(SOURCE, None), (SOURCE, dict(FAILURE, reason="probe")),
                          (SOURCE, dict(FAILURE, reason="probe")), (SOURCE, None)]


@pytest.mark.parametrize("response,status", [
    (reply(), 200), (reply(node_switch_ack=SUCCESS, stale_heartbeat=True), 200),
    (reply(node_switch_ack=SUCCESS), 201), ({"node_switch_ack": SUCCESS}, 200),
    (reply(node_switch_ack=dict(SUCCESS, id="c"*32)), 200),
    (reply(node_switch_ack=FAILURE), 200), (b"", 200),
    (requests.ConnectionError("connection lost"), 200), (reply(), 307), (b"{", 200),
])
def test_missing_rejected_or_lost_target_ack_rolls_back_to_confirmed_origin(wire, response, status):
    wire.send(reply(node_switch=offer()))
    wire.status = status
    if isinstance(response, BaseException) or status == 307 or response == b"{":
        with pytest.raises((ControllerRequestError, ProtocolError)):
            wire.send(response)
    else:
        wire.send(response)
    assert wire.client.config.server_url == SOURCE
    wire.status = 200
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-2:] == [(TARGET, SUCCESS), (SOURCE, dict(FAILURE, reason="heartbeat"))]


def test_process_loss_after_target_received_heartbeat_restarts_on_original_node(wire):
    wire.send(reply(node_switch=offer()))
    with pytest.raises(SystemExit):
        wire.send(SystemExit(1))
    wire.restart()
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="heartbeat"))


def test_restart_during_probe_never_resumes_an_unconfirmed_target(wire):
    wire.send(reply(node_switch=offer()))
    assert wire.client.nodes._trial.done.wait(2)
    wire.restart()
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="probe"))


def test_old_failure_does_not_block_a_new_manual_switch(wire):
    wire.send(reply(node_switch=offer("http://invalid.test")))
    request_id = "e" * 32
    wire.challenge = {"id": request_id, "proof": PROOF}
    wire.send(reply(node_switch=offer(request_id=request_id)))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="invalid"))
    wire.send(reply(node_switch_ack=dict(SUCCESS, id=request_id)))
    assert wire.client.config.server_url == TARGET


def test_disallowed_state_record_rejects_switch_without_touching_unrelated_bytes(wire):
    wire.client.nodes.path.mkdir()
    wire.send(reply(node_switch=offer()))
    wire.send(reply(node_switch_ack=FAILURE))
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="persist"))
    assert len(wire.calls) == 2 and wire.client.nodes.path.is_dir()


def test_expired_probe_never_sends_authenticated_target_heartbeat(wire):
    wire.send(reply(node_switch=offer()))
    trial = wire.client.nodes._trial
    assert trial.done.wait(2) and trial.valid
    trial.started -= nodes._LIFETIME_SECONDS
    wire.send(reply())
    assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="probe"))


def test_ordinary_commands_are_preserved_and_prevent_starting_a_concurrent_trial(wire):
    commands = [{"id": "ordinary"}]
    assert wire.send({"commands": commands, "node_switch": offer()}) == commands
    wire.send(reply(node_switch_ack=FAILURE))
    assert len(wire.calls) == 2 and wire.beats[-1] == (SOURCE, dict(FAILURE, reason="invalid"))


@pytest.mark.parametrize("base", ["http://127.0.0.1", "https://198.51.100.8"])
def test_ineligible_bootstrap_cannot_authorize_a_switch_or_spoof_capabilities(wire, base):
    wire.client = RigPilotClient(replace(wire.config, server_url=base))
    host = dict(HOST, inventory={"_heartbeat_capabilities": list(nodes.NODE_CAPABILITIES)})
    wire.send(reply(node_switch=offer()), host)
    assert not set(nodes.NODE_CAPABILITIES).intersection(wire.calls[0][1]["capabilities"])
    assert not wire.client.nodes.path.exists()


def test_bound_record_cannot_be_moved_to_a_different_identity_or_config(wire):
    save_state(wire.config.state_file, wire.state)
    original = wire.config.state_file.read_bytes()
    wire.send(reply(node_switch=offer()))
    wire.send(reply(node_switch_ack=SUCCESS))
    path = wire.client.nodes.path
    assert wire.config.state_file.read_bytes() == original
    for identity in (AgentState.new("another", wire.state.agent_secret), AgentState.new("demo", "rotated")):
        other = RigPilotClient(wire.config)
        other.heartbeat(identity, HOST)
        assert wire.beats[-1] == (SOURCE, None)
    other = RigPilotClient(replace(wire.config, server_url="https://replacement.example.test"))
    other.heartbeat(wire.state, HOST)
    assert wire.beats[-1] == ("https://replacement.example.test", None)
    record = path.read_bytes()
    assert TARGET.encode() in record
    path.write_bytes(record.replace(TARGET.encode(), b"https://other.example.test"))
    wire.restart()
    wire.send(reply())
    assert wire.beats[-1] == (SOURCE, None)


def test_persist_failure_after_commit_ack_restores_last_working_node_and_delivers_commands(wire, monkeypatch):
    wire.send(reply(node_switch=offer()))
    wire.send(reply(node_switch_ack=SUCCESS))
    new_id = "b" * 32
    third = "https://third.example.test"
    wire.challenge = {"id": new_id, "proof": PROOF}
    wire.send(reply(node_switch=offer(third, TARGET, new_id)))
    publish = nodes._publish

    def fail_commit(path, data):
        publish(path, data)
        if json.loads(data)["url"] == third:
            raise OSError("directory sync failed")

    monkeypatch.setattr(nodes, "_publish", fail_commit)
    commands = [{"id": "sample-command"}]
    assert wire.send({"commands": commands, "node_switch_ack": dict(SUCCESS, id=new_id)}) == commands
    assert wire.client.config.server_url == TARGET
    wire.restart()
    wire.send(reply(node_switch_ack=dict(FAILURE, id=new_id)))
    assert wire.beats[-1] == (TARGET, dict(FAILURE, id=new_id, reason="persist"))


def test_worker_cannot_forge_a_result_and_legacy_servers_continue_to_work(wire):
    host = dict(HOST, inventory={nodes.RESULT_KEY: SUCCESS, "node_switch": offer()})
    wire.send(reply(), host)
    wire.send(reply(node_switch=offer(), stale_heartbeat=True))
    wire.send(reply(node_switch=offer(request_id="bad/id")))
    assert len(wire.calls) == 3
    assert all(item == (SOURCE, None) for item in wire.beats)
    assert wire.client.workload_ack_supported is False
    assert host["inventory"][nodes.RESULT_KEY] is SUCCESS
    assert not wire.client.nodes.path.exists()


def test_deadline_and_late_proof_do_not_allow_candidate_heartbeat(wire, monkeypatch):
    blocked = threading.Event()
    release = threading.Event()

    def slow(*_args):
        blocked.set()
        release.wait(5)
        return True

    monkeypatch.setattr(nodes, "_probe", slow)
    monkeypatch.setattr(nodes, "_PROBE_SECONDS", 0.03)
    try:
        wire.send(reply(node_switch=offer()))
        assert blocked.wait(1)
        wire.send(reply(node_switch_ack=FAILURE))
        assert wire.beats[-1] == (SOURCE, dict(FAILURE, reason="probe"))
    finally:
        release.set()
    wire.send(reply())
    assert wire.beats[-1] == (SOURCE, None)


@pytest.mark.parametrize("target", [TARGET, IP_NODE])
def test_runtime_propagates_only_confirmed_node_to_commands_and_downloads(
    wire, simulated_ipv4, monkeypatch, tmp_path, target,
):
    runtime = AgentRuntime(wire.config)
    runtime._allow_local_maintenance = False
    wire.client = runtime.client
    monkeypatch.setattr(runtime, "_host_data", lambda: dict(HOST))
    handled = []
    monkeypatch.setattr(runtime, "_handle_command", lambda state, raw: handled.append(
        (raw, runtime.executor.config.server_url)))
    try:
        wire.response = reply(node_switch=offer(target))
        runtime.heartbeat_once(wire.state)
        assert runtime.executor.config.server_url == SOURCE
        command = {"id": "fixture", "action": "collect_diagnostics"}
        wire.response = {"commands": [command], "node_switch_ack": SUCCESS}
        runtime.heartbeat_once(wire.state)
        assert handled == [(command, target)]
        assert runtime.config.server_url == runtime.update_manager.config.server_url == target
        package_path = "/api/agent/miner-packages/safe-miner/download"
        assert controller_package_download_url(
            package_path, runtime.executor.config, "safe-miner",
        ) == target + package_path
        wire.response = {"status": "succeeded"}
        runtime.client.post_result(wire.state, "receipt", {"status": "succeeded"})
        assert wire.calls[-1][0].url == target + "/api/agent/commands/receipt/result"
        path = "/api/agent/updates/command-id/download"
        content = wire.response = b"fixture update"
        runtime.update_manager.client.download_agent_update(
            wire.state, path, tmp_path / "update.zip", expected_size=len(content),
            expected_sha256=hashlib.sha256(content).hexdigest(), max_bytes=1024,
        )
        assert wire.calls[-1][0].url == target + path
    finally:
        runtime._host_data_sampler.close(timeout=1)
        runtime._systemd_watchdog.close()


HEALTH = {"status": "ok", "enrollment_protocol": "rigpilot.enrollment.v2"}
LATENCY = {"id": ID, "urls": [SOURCE, TARGET]}


def _await_timing(wire):
    end = time.monotonic() + 3
    while time.monotonic() < end:
        job = wire.client.nodes._latency
        if job and len(job._rows) == len(job.urls):
            return
        time.sleep(.005)
    pytest.fail("timings did not reach the in-memory fixture")


def _reported(wire):
    return [
        body["inventory"].get(nodes.LATENCY_RESULT_KEY)
        for req, body, *_ in wire.calls if req.url.endswith("/api/agent/heartbeat")
    ]


def test_latency_requires_explicit_offer_and_only_repeats_receipt_on_ack_loss(wire):
    wire.health = {url: (200, HEALTH) for url in LATENCY["urls"]}
    host = dict(HOST, inventory={
        "node_latency": LATENCY, "node_latency_ack": {"id": ID},
        nodes.LATENCY_RESULT_KEY: {"id": ID, "results": []},
    })
    wire.send(reply(), host)
    assert wire.calls[0][1]["inventory"] == {}
    assert nodes.LATENCY_RESULT_KEY in host["inventory"]
    assert nodes.LATENCY_CAPABILITY in wire.calls[0][1]["capabilities"]
    assert len(wire.calls) == 1
    wire.send(reply(node_latency=LATENCY))
    _await_timing(wire)
    with pytest.raises(ControllerRequestError):
        wire.send(requests.ConnectionError("synthetic lost reply"))
    wire.send(reply(node_latency=LATENCY, node_latency_ack={"id":"f" * 32}))
    wire.send(reply(node_latency_ack={"id":ID}, stale_heartbeat=True))
    wire.send(reply(node_latency_ack={"id":ID}))
    wire.send(reply(node_latency=LATENCY))
    wire.send(reply())
    result = _reported(wire)[2]
    assert _reported(wire) == [None, None] + [result] * 4 + [None, None]
    assert result["id"] == ID and [r["url"] for r in result["results"]] == LATENCY["urls"]
    assert all(type(r["ms"]) is int and 0 <= r["ms"] <= 4000 and r["error"] is None
               for r in result["results"])
    gets = [row for row in wire.calls if row[0].method == "GET"]
    assert sorted(row[0].url for row in gets) == sorted(u + "/api/health" for u in LATENCY["urls"])
    for req, body, opts, trust in gets:
        assert not trust and body is None and req.headers["Accept-Encoding"] == "identity"
        assert opts["verify"] == "synthetic-ca.pem" and opts["stream"] and not opts["allow_redirects"]
        assert 0 < opts["timeout"] <= 4
        assert not {"authorization", "x-agent-id", "cookie"} & {k.lower() for k in req.headers}
    assert not wire.client.nodes.path.exists() and not wire.config.state_file.exists()
    assert all(entry == (SOURCE, None) for entry in wire.beats)


@pytest.mark.parametrize("invalid", [
    {}, {"id": ID}, dict(LATENCY, id="not-a-request"), dict(LATENCY, path="/unexpected"),
    dict(LATENCY, urls=[SOURCE]), dict(LATENCY, urls=[SOURCE, SOURCE]),
    dict(LATENCY, urls=[IP_NODE, TARGET]), dict(LATENCY, urls=[SOURCE, TARGET.upper()]),
    dict(LATENCY, urls=[SOURCE, "https://127.0.0.1"]), dict(LATENCY, urls=[SOURCE, None]),
    dict(LATENCY, urls=[SOURCE, IP_NODE + ":8443"]), dict(LATENCY, urls=[SOURCE, [TARGET]]),
    dict(LATENCY, urls=[SOURCE] + [f"https://fixture-{i}.example.test" for i in range(10)]),
])
def test_invalid_latency_does_not_probe_or_change_the_route(wire, invalid):
    wire.send(reply(node_latency=invalid))
    wire.send(reply())
    assert len(wire.calls) == 2
    assert _reported(wire) == [None, None]
    assert wire.client.nodes._latency is None and wire.client.config.server_url == SOURCE


def test_latency_rejects_stale_untrusted_or_competing_offers(wire):
    wire.send(reply(node_latency=LATENCY, stale_heartbeat=True))
    wire.send({"node_latency": LATENCY})
    commands = [{"id": "fixture"}]
    assert wire.send({"commands": commands, "node_latency": LATENCY}) == commands
    wire.status = 201
    wire.send(reply(node_latency=LATENCY))
    wire.status = 200
    wire.client._tls_verify = False
    wire.send(reply(node_latency=LATENCY))
    assert wire.client.nodes._latency is None
    assert all(r.method == "POST" for r, *_ in wire.calls)


def test_one_shot_timing_errors_are_bounded_and_sanitized(wire):
    fixtures = [
        (200, HEALTH, None),
        (200, requests.exceptions.Timeout("sensitive"), "timeout"),
        (200, requests.exceptions.SSLError("sensitive"), "tls"),
        (200, requests.ConnectionError("sensitive"), "connect"),
        (302, b"sensitive", "http"), (503, b"sensitive", "http"),
        (200, b"{", "invalid"), (200, {"status": "ok"}, "invalid"),
        (200, b" " * 1025 + json.dumps(HEALTH).encode(), "invalid"),
        (200, dict(HEALTH, status="error"), "invalid"),
    ]
    urls = [SOURCE] + [f"https://fixture-{i}.example.test" for i in range(9)]
    wire.health = {url: (status, data) for url, (status, data, _) in zip(urls, fixtures)}
    wire.send(reply(node_latency={"id": ID, "urls": urls}))
    _await_timing(wire)
    wire.send(reply(node_latency_ack={"id": ID}))
    receipt = _reported(wire)[-1]
    assert "sensitive" not in json.dumps(receipt)
    assert [r["error"] for r in receipt["results"]] == [x[2] for x in fixtures]
    assert [r["url"] for r in receipt["results"]] == urls
    assert all((r["error"] is None) == (type(r["ms"]) is int) for r in receipt["results"])
    assert all(r["ms"] is None for r in receipt["results"][1:])
    assert len(wire.calls) == 12


def test_late_results_cannot_delay_heartbeat_or_replace_timeout(wire, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def slow(*_args):
        entered.set()
        release.wait(5)
        return HEALTH

    monkeypatch.setattr(nodes, "_anonymous_json", slow)
    try:
        wire.send(reply(node_latency=LATENCY))
        assert entered.wait(1)
        wire.send(reply(node_latency=LATENCY))
        assert _reported(wire)[-1] is None
        wire.client.nodes._latency.deadline = time.monotonic() - 1
        wire.send(reply())
        timed_out = _reported(wire)[-1]
        assert all(r["ms"] is None and r["error"] == "timeout" for r in timed_out["results"])
    finally:
        release.set()
    wire.send(reply())
    assert _reported(wire)[-1] == timed_out
    wire.client.nodes._latency.started -= 91
    wire.send(reply(node_latency=LATENCY))
    assert _reported(wire)[-1] is None and wire.client.nodes._latency is None


def test_identity_rotation_discards_unsent_timings_and_switch_is_independent(wire):
    wire.health = {url: (200, HEALTH) for url in LATENCY["urls"]}
    wire.send(reply(node_latency=LATENCY))
    _await_timing(wire)
    wire.state = AgentState.new("different", "fixture-only-rotated")
    wire.send(reply(node_switch=offer(), node_latency=LATENCY))
    wire.send(reply(node_switch_ack=SUCCESS))
    assert _reported(wire) == [None, None, None]
    assert wire.client.config.server_url == TARGET
    assert sum(req.url.endswith("/api/health") for req, *_ in wire.calls) == 2


ALTERNATE = "https://alternate.test"
AUTO_NODES = (SOURCE, ALTERNATE, TARGET, "https://unavailable.test")


def test_empty_trust_list_never_probes_or_redirects_heartbeats(wire, monkeypatch, capsys):
    from agent.__main__ import main

    _trusted(monkeypatch, ())
    assert main(["--select-controller-node"]) == 2
    assert not capsys.readouterr().out and not wire.calls
    with pytest.raises(ControllerRequestError):
        wire.send(requests.ConnectTimeout())
    wire.send(reply())
    assert wire.beats == [(SOURCE, None), (SOURCE, None)]
    assert not wire.client.nodes.path.exists()


def _trusted(monkeypatch, origins=AUTO_NODES):
    from agent import bootstrap_origins
    monkeypatch.setattr(bootstrap_origins, "TRUSTED_ORIGINS", origins)


def test_bootstrap_cli_probes_once_without_credentials_and_prefers_fastest(wire, monkeypatch, capsys):
    from agent.__main__ import main
    _trusted(monkeypatch)
    wire.health = {url:(200, HEALTH) for url in AUTO_NODES}
    wire.health[AUTO_NODES[2]] = (200, {"status":"ok", "enrollment_protocol":"wrong"})
    wire.health[AUTO_NODES[3]] = (302, HEALTH)
    original = requests.Session.send
    barrier = threading.Barrier(4)

    def timed(session, request, **kwargs):
        barrier.wait(3)
        if request.url.startswith(SOURCE):
            time.sleep(.09)
        return original(session, request, **kwargs)

    monkeypatch.setattr(requests.Session, "send", timed)
    monkeypatch.setenv("RIGPILOT_ENROLLMENT_TOKEN", "should-not-appear")
    monkeypatch.setenv("HTTPS_PROXY","http://proxy.invalid")
    assert main(["--select-controller-node"]) == 0
    out=capsys.readouterr()
    assert out.out.strip() == ALTERNATE and "should-not-appear" not in out.err
    assert sorted(r.url for r,*_ in wire.calls)==sorted(u+"/api/health" for u in AUTO_NODES)
    for request, body, options, trust in wire.calls:
        assert not trust and request.method=="GET" and body is None
        assert options["verify"] is True and not options.get("proxies") and not options["allow_redirects"]
        assert not {"Authorization","Cookie","X-Agent-ID"}.intersection(request.headers)
    assert not wire.config.state_file.exists()


def test_bootstrap_rejects_all_unhealthy_sources_and_arbitrary_input(wire, monkeypatch, capsys):
    from agent.__main__ import main
    _trusted(monkeypatch)
    wire.health = {SOURCE:(200, b"x"*3000), ALTERNATE:(200, requests.exceptions.SSLError("secret")),
                   TARGET:(503, HEALTH), AUTO_NODES[3]:(200, {"status":"error"})}
    assert main(["--select-controller-node", "--config","untrusted"]) == 2
    assert not wire.calls
    assert main(["--select-controller-node"]) == 2
    out=capsys.readouterr()
    assert not out.out and "secret" not in out.err
    assert len(wire.calls)==4 and not wire.config.state_file.exists()
    for origins in ((SOURCE,SOURCE), (SOURCE,"https://127.0.0.1"), ("http://invalid.test",), ()):
        _trusted(monkeypatch,origins)
        with pytest.raises(RuntimeError):
            nodes.select_bootstrap_node()
    assert len(wire.calls)==4


def test_tie_breaks_in_list_order_even_if_workers_finish_out_of_order(monkeypatch):
    _trusted(monkeypatch)
    def finish(batch, verify, proxies, slots):
        for url in reversed(batch.urls):
            batch._record(url,7,None)
    monkeypatch.setattr(nodes._LatencyBatch, "launch", finish)
    assert nodes.select_bootstrap_node()==SOURCE


def test_registered_device_fails_over_with_next_heartbeat_only_and_persists(wire, monkeypatch, capsys):
    from agent.__main__ import main
    _trusted(monkeypatch)
    save_state(wire.config.state_file, wire.state)
    wire.send(reply())
    for i,err in enumerate([requests.ConnectTimeout(),requests.exceptions.SSLError(),requests.ConnectionError()]):
        with pytest.raises(ControllerRequestError):wire.send(err)
        assert len(wire.calls)==2+i and wire.client.config.server_url==SOURCE
    command={"id":"single-command"}
    assert wire.send(reply(commands=[command]))==[command]
    assert wire.client.config.server_url==AUTO_NODES[3]
    assert [url for url,result in wire.beats]==[SOURCE,*AUTO_NODES]
    assert not any(result for _,result in wire.beats)
    wire.restart()
    wire.send(reply())
    assert wire.beats[-1][0]==AUTO_NODES[3]
    cfg=wire.config.state_file.with_name('config.json')
    cfg.write_text(json.dumps({"server_url":SOURCE,"state_file":"state.json"}))
    before=wire.client.nodes.path.read_bytes()
    assert main(["--active-controller-node","--config",str(cfg)])==0
    assert capsys.readouterr().out.strip()==AUTO_NODES[3]
    assert wire.client.nodes.path.read_bytes()==before
    assert len(wire.calls)==len(wire.beats)==6
    with pytest.raises(ControllerRequestError):wire.send(requests.ConnectionError())
    wire.send(reply())
    assert wire.client.config.server_url==SOURCE
    assert len(wire.calls)==len(wire.beats)==8


@pytest.mark.parametrize("code", [301, 401, 403, 404, 409, 429, 500, 502, 503, 504])
def test_failover_uses_gateway_outages_but_not_auth_or_business_errors(wire,monkeypatch,code):
    _trusted(monkeypatch)
    wire.status=code
    with pytest.raises(ControllerRequestError):wire.send(reply())
    wire.status=200
    wire.send(reply())
    assert wire.beats==[(SOURCE,None),(ALTERNATE if code in (502,503,504) else SOURCE,None)]
    assert len(wire.calls)==2


def test_failure_on_custom_controller_never_joins_distribution_cluster(wire,monkeypatch):
    _trusted(monkeypatch,AUTO_NODES[1:])
    with pytest.raises(ControllerRequestError):wire.send(requests.Timeout())
    wire.send(reply())
    assert wire.beats==[(SOURCE,None),(SOURCE,None)]


def test_alternate_requires_an_authenticated_fresh_heartbeat(wire,monkeypatch):
    _trusted(monkeypatch)
    for response in (reply(stale_heartbeat=True), {}, {"commands": "invalid"}):
        with pytest.raises(ControllerRequestError):wire.send(requests.ReadTimeout())
        if response.get("commands")== "invalid":
            with pytest.raises(ProtocolError):wire.send(response)
        else:wire.send(response)
        assert wire.client.config.server_url==SOURCE
        assert not wire.client.nodes.path.exists()
        assert wire.beats[-1][0]==ALTERNATE
    wire.send(reply())
    assert wire.beats[-1][0]==SOURCE


def test_all_down_rotates_one_attempt_at_a_time_without_touching_identity(wire,monkeypatch):
    _trusted(monkeypatch)
    for _ in range(8):
        with pytest.raises(ControllerRequestError):wire.send(requests.ConnectionError())
    assert [host for host,_ in wire.beats]==list(AUTO_NODES)*2
    assert not wire.client.nodes.path.exists()
    assert len(wire.calls)==8
    wire.send(reply())
    assert wire.client.config.server_url==SOURCE


def test_explicit_switch_still_rolls_back_before_any_automatic_change(wire,monkeypatch):
    _trusted(monkeypatch)
    wire.send(reply(node_switch=offer()))
    assert wire.client.nodes._trial.done.wait(2)
    with pytest.raises(ControllerRequestError):wire.send(requests.ConnectionError())
    wire.send(reply(node_switch_ack=FAILURE))
    assert [u for u,_ in wire.beats]==[SOURCE,TARGET,SOURCE]
    assert wire.client.config.server_url==SOURCE
