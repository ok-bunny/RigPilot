"""Verify the endpoint selection of the public first-boot service."""

from contextlib import nullcontext
import json
from pathlib import Path
import runpy
from types import SimpleNamespace
from unittest.mock import Mock

import pytest


FIRSTBOOT = Path(__file__).resolve().parents[1] / "rootfs-overlay/usr/libexec/rigpilot-firstboot"


@pytest.fixture(autouse=True)
def clean_environment(monkeypatch):
    monkeypatch.delenv("RIGPILOT_CONTROLLER_URL", raising=False)
    monkeypatch.delenv("RIGPILOT_CONTROLLER_URLS", raising=False)


@pytest.fixture
def boot(tmp_path, monkeypatch):
    # run_path returns a copy. Patch the actual namespace used by its functions.
    ns = runpy.run_path(str(FIRSTBOOT))["agent_config"].__globals__
    for key in ("REGISTRATION_JOURNAL", "CONFIG_FILE", "STATE_FILE"):
        monkeypatch.setitem(ns, key, tmp_path / key)
    return ns


def test_firstboot_uses_device_specific_controller(monkeypatch):
    firstboot = runpy.run_path(str(FIRSTBOOT))
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URL", "https://controller.example.invalid/site/")
    assert firstboot["agent_config"]("sample-device")["server_url"] == "https://controller.example.invalid/site"


@pytest.mark.parametrize("url", [None, "http://controller.example.invalid", "https://user@controller.example.invalid", "https://controller.example.invalid/?secret=fixture"])
def test_firstboot_rejects_missing_or_unsafe_controller(monkeypatch, url):
    firstboot = runpy.run_path(str(FIRSTBOOT))
    if url is None:
        monkeypatch.delenv("RIGPILOT_CONTROLLER_URL", raising=False)
    else:
        monkeypatch.setenv("RIGPILOT_CONTROLLER_URL", url)
    with pytest.raises(firstboot["ProvisionError"]):
        firstboot["agent_config"]("sample-device")


A = "https://a.example.test"
B = "https://b.example.test"


@pytest.mark.parametrize("urls", [
    A + " " + A + "/", A + " http://b.example.test", A + " " + B + "?",
    A + "#", A + "\\\\bad", A + ":0", A + " https://user@b.example.test",
    " ".join(f"https://site-{i}.example.test" for i in range(11)),
])
def test_malformed_or_duplicate_list_fails_closed(boot, monkeypatch, urls):
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URLS", urls)
    with pytest.raises(boot["ProvisionError"]):
        boot["controller_nodes"]()


def test_only_one_source_of_trust(boot, monkeypatch):
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URL", A)
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URLS", B)
    with pytest.raises(boot["ProvisionError"]):
        boot["controller_nodes"]()


@pytest.mark.parametrize("key", ["server_url", "controller_url", "controller_node"])
@pytest.mark.parametrize("mode", ["enrollment", "replacement"])
def test_removable_media_cannot_redirect_exchange(boot, tmp_path, key, mode):
    path = tmp_path / "input.json"
    document = {
        "schema": boot[mode.upper() + "_SCHEMA"],
        mode + "_token": ("rpe_" if mode == "enrollment" else "rpr_") + "x" * 43,
        key: 1 if key == "controller_node" else A,
    }
    path.write_text(json.dumps(document))
    with pytest.raises(boot["ProvisionError"]):
        boot["parse_" + mode](path)


@pytest.mark.parametrize("kind", ["Enrollment", "Replacement"])
def test_firstboot_pins_selected_controller_across_retries(boot, monkeypatch, kind):
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URLS", f"{A} {B}")
    # Run the two probes synchronously against a deterministic clock.
    clock = iter([0.0, 0.0, 0.2, 0.2, 0.25, 0.25, 0.25])
    monkeypatch.setitem(boot, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    def inline(*, target, args, daemon):
        return SimpleNamespace(start=lambda: target(*args))
    monkeypatch.setitem(boot, "threading", SimpleNamespace(Thread=inline))
    probes = Mock()
    monkeypatch.setitem(boot, "_probe_controller", probes)
    original = boot[kind]("fixture", "sample") if kind == "Enrollment" else boot[kind]("fixture")
    chosen, probed = boot["_bind_controller"](original, None)
    assert probed and chosen.controller_url == B
    assert [call.args[0] for call in probes.call_args_list] == [A, B]
    boot["_write_registration_journal"](chosen, phase="exchange_started")
    # An interruption before the config rename cannot change the destination.
    journal = boot["_load_registration_journal"]()
    resumed, probed = boot["_bind_controller"](original, journal)
    assert not probed and resumed == chosen
    boot["_validate_registration_journal"](resumed, journal)
    assert boot["_registration_config"](resumed)["server_url"] == B
    assert probes.call_count == 2
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URLS", A)
    with pytest.raises(boot["ProvisionError"]):
        boot["_load_registration_journal"]()


def test_no_eligible_controller_creates_no_claim(boot, monkeypatch):
    monkeypatch.setenv("RIGPILOT_CONTROLLER_URLS", f"{A} {B}")
    monkeypatch.setitem(boot, "_probe_controller", Mock(side_effect=OSError))
    with pytest.raises(boot["ProvisionRetry"]):
        boot["_bind_controller"](boot["Replacement"]("fixture"), None)
    assert not boot["REGISTRATION_JOURNAL"].exists()
    assert not boot["CONFIG_FILE"].exists()


@pytest.mark.parametrize("status, body, valid", [
    (200, b'{"status":"ok","enrollment_protocol":"rigpilot.enrollment.v2"}', True),
    (302, b'{"status":"ok","enrollment_protocol":"rigpilot.enrollment.v2"}', False),
    (200, b'{"status":"ok"}', False),
    (200, b'{"status":"ok","status":"ok","enrollment_protocol":"rigpilot.enrollment.v2"}', False),
    (200, b"x" * 2049, False),
])
def test_health_probe_uses_verified_https_without_credentials(boot, monkeypatch, status, body, valid):
    connection = Mock()
    reply = Mock(status=status, length=len(body))
    reply.getheader.return_value = "identity"
    reply.read.return_value = body
    connection.getresponse.return_value = nullcontext(reply)
    factory = Mock(return_value=connection)
    monkeypatch.setattr(boot["http"].client, "HTTPSConnection", factory)
    context = boot["ssl"].create_default_context()
    with nullcontext() if valid else pytest.raises((ValueError, boot["ProvisionError"])):
        boot["_probe_controller"](A + "/site", 1.0, context)
    factory.assert_called_once_with("a.example.test", timeout=1.0, context=context)
    assert connection.request.call_args.args == ("GET", "/site/api/health")
    assert set(connection.request.call_args.kwargs["headers"]) == {
        "Accept", "Accept-Encoding", "Connection", "User-Agent"
    }
    connection.close.assert_called_once_with()
