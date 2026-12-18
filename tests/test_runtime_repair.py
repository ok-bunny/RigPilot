"""Controller regressions for minimal host snapshots and live log retention."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from controller_test_support import auth, controller_settings_kwargs, login
from server import main
from server.config import Settings
from server.database import Database
from server.schemas import LAN_NETWORKS


def _enroll(client, settings):
    token = login(client, settings.admin_username, settings.admin_password)
    issued = client.post("/api/enrollment-tokens", headers=auth(token),
                         json={"label": "test-device", "ttl_minutes": 30})
    assert issued.status_code == 200
    enrolled = client.post("/api/agent/enroll", json={
        "enrollment_token": issued.json()["token"], "name": "test-device",
        "hostname": "test-device.example.test", "os_family": "linux", "agent_version": "0.8.68",
    })
    assert enrolled.status_code == 201
    return enrolled.json()


@pytest.mark.parametrize("family,description,fallback", [
    ("Linux", "Ubuntu 24.04.1 LTS", "linux"),
    ("Windows", "Windows 11 Pro", "win32"),
])
def test_minimal_heartbeat_keeps_only_platform_for_same_host(tmp_path, family, description, fallback):
    settings = Settings(**controller_settings_kwargs(tmp_path))
    with TestClient(main.create_app(settings), base_url="https://console.example.test") as client:
        device = _enroll(client, settings)
        headers = {**auth(device["agent_secret"]), "X-Agent-ID": device["agent_id"]}

        def heartbeat(platform, **changes):
            response = client.post("/api/agent/heartbeat", headers=headers, json={
                "hostname": "test-device.example.test", "os_family": family,
                "platform": platform, "agent_version": "0.8.68", **changes,
            })
            assert response.status_code == 200
            with client.app.state.db.connection() as db:
                return db.execute("SELECT * FROM agents WHERE id=?", (device["agent_id"],)).fetchone()

        full = heartbeat(description, metrics={"cpu_percent": 10}, inventory={"sample": 1},
                         local_ip_addresses=[str(next(LAN_NETWORKS[0].hosts()))])
        minimal = heartbeat(fallback, agent_version="0.8.69", inventory={"workload_counter_status": {}})
        assert minimal["platform"] == description
        assert minimal["last_seen"] > full["last_seen"] and minimal["agent_version"] == "0.8.69"
        assert "cpu_percent" not in json.loads(minimal["metrics_json"])
        assert "sample" not in json.loads(minimal["inventory_json"])
        assert json.loads(minimal["local_ip_addresses_json"]) == []
        assert heartbeat(fallback)["platform"] == description
        assert heartbeat(description + " updated")["platform"] == description + " updated"
        assert heartbeat(fallback, inventory={"sample": 2})["platform"] == fallback
        heartbeat(description)
        assert heartbeat(fallback, hostname="different.example.test")["platform"] == fallback
        heartbeat(description)
        assert heartbeat("darwin", os_family="Darwin")["platform"] == "darwin"


def _insert_log(db, agent_id, key, *, status="succeeded", finished="2020-01-01T00:00:00+00:00",
                action="collect_miner_logs", transient=True):
    db.execute(
        """INSERT INTO commands
           (id, agent_id, action, status, created_by, created_at, expires_at, finished_at, is_transient)
           VALUES(?, ?, ?, ?, (SELECT id FROM users WHERE username='admin'),
                  '2020-01-01T00:00:00+00:00', '2099-01-01T00:00:00+00:00', ?, ?)""",
        (key, agent_id, action, status, finished, transient),
    )


def test_transient_log_retention_is_bounded_and_excludes_other_commands(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path))
    with TestClient(main.create_app(settings)) as client:
        agent_id = _enroll(client, settings)["agent_id"]
        with client.app.state.db.connection() as db:
            for status in ("succeeded", "failed", "cancelled", "expired", "running", "queued", "dispatched"):
                _insert_log(db, agent_id, status, status=status)
            _insert_log(db, agent_id, "ordinary", transient=False)
            _insert_log(db, agent_id, "other", action="collect_diagnostics")
            _insert_log(db, agent_id, "missing", finished=None)
            _insert_log(db, agent_id, "invalid", finished="invalid")
            _insert_log(db, agent_id, "boundary", finished="2020-01-01T00:01:00+00:00")
            _insert_log(db, agent_id, "new", finished="2020-01-01T00:02:00+00:00")
            params = {"now": "2020-01-01T00:16:00+00:00", "retention_minutes": 15}
            with pytest.raises(ValueError):
                Database.prune_transient_logs(db, max_rows=-1, **params)
            assert Database.prune_transient_logs(db, max_rows=3, **params) == 3
            assert Database.prune_transient_logs(db, max_rows=3, **params) == 1
            assert Database.prune_transient_logs(db, max_rows=3, **params) == 0
            assert {row[0] for row in db.execute("SELECT id FROM commands")} == {
                "running", "queued", "dispatched", "ordinary", "other", "missing", "invalid", "boundary", "new",
            }


def test_periodic_prune_waits_for_first_tick_without_new_log_request(tmp_path, monkeypatch):
    settings = Settings(**controller_settings_kwargs(tmp_path))
    with TestClient(main.create_app(settings)) as client:
        agent_id = _enroll(client, settings)["agent_id"]
        with client.app.state.db.connection() as db:
            _insert_log(db, agent_id, "old")
            _insert_log(db, agent_id, "durable", transient=False)

    async def exercise():
        tick = asyncio.Event()
        waiting = asyncio.Event()

        async def sleep(seconds):
            assert seconds == 60
            waiting.set()
            await tick.wait()
            tick.clear()

        cleanup_calls = []
        original_retry = main._retry_miner_retirements

        def retry(database, settings):
            cleanup_calls.append(database)
            return original_retry(database, settings)

        monkeypatch.setattr(main, "_retry_miner_retirements", retry)
        # Only the application module sees this clock. Keep the event loop intact.
        monkeypatch.setattr(main, "asyncio", SimpleNamespace(
            sleep=sleep, to_thread=asyncio.to_thread, create_task=asyncio.create_task, CancelledError=asyncio.CancelledError,
        ))
        app = main.create_app(settings)
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(waiting.wait(), 5)
            with app.state.db.connection() as db:
                assert db.execute("SELECT COUNT(*) FROM commands").fetchone()[0] == 2
            assert cleanup_calls == []
            waiting.clear()
            tick.set()
            await asyncio.wait_for(waiting.wait(), 5)
            with app.state.db.connection() as db:
                assert cleanup_calls == [app.state.db]
                assert [row[0] for row in db.execute("SELECT id FROM commands")] == ["durable"]

    asyncio.run(exercise())
