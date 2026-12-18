"""Isolated ASGI tests for package storage failures, using synthetic bytes only."""
import errno
import hashlib
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from controller_test_support import auth, controller_settings_kwargs, create_user, login
from server import main
from server.config import Settings


PAYLOAD = b"synthetic-miner"
BINARY = {"Content-Type": "application/octet-stream"}
PARAMS = {
    "name": "Synthetic", "archive_type": "zip", "filename": "synthetic.zip",
    "managed_miner_type": "seine", "managed_channel": "test",
    "managed_os_family": "windows", "version": "0.2.45",
}


@pytest.fixture
def api(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path), max_miner_package_bytes=1024,
                        max_agent_release_bytes=1024)
    with TestClient(main.create_app(settings)) as client:
        token = login(client, settings.admin_username, settings.admin_password)
        yield SimpleNamespace(client=client, settings=settings, token=token, headers=auth(token),
                              database=client.app.state.db, root=tmp_path / "miner-packages")


def post_package(api, content=PAYLOAD):
    return api.client.post("/api/miner-packages/upload", params=PARAMS, content=content,
                           headers={**api.headers, **BINARY})


def upload(api):
    response = post_package(api)
    assert response.status_code == 201, response.text
    package_id = response.json()["id"]
    target = api.root / package_id / PARAMS["filename"]
    assert target.read_bytes() == PAYLOAD
    return package_id, target


def record(api, package_id):
    with api.database.connection() as db:
        row = db.execute("SELECT * FROM miner_packages WHERE id=?", (package_id,)).fetchone()
    return dict(row) if row else None


def test_restore_only_exact_missing_package_without_replacing_flight(api):
    package_id, target = upload(api)
    package = record(api, package_id)
    with api.database.connection() as db:
        db.execute("""INSERT INTO wallets(id,name,coin,address,created_by,created_at,updated_at)
                      VALUES('wallet','fixture','BNT','demo',?,'now','now')""", (package["created_by"],))
        db.execute("""INSERT INTO flight_sheets(id,name,miner_type,miner_version,coin,wallet_id,pool_url,
                      miner_profile,miner_package_id,worker_name_template,created_by,created_at,updated_at)
                      VALUES('flight','fixture','seine',?,'BNT','wallet','fixture','fixture',?,
                             'fixture',?,'now','now')""", (package["version"], package_id, package["created_by"]))
    target.unlink()
    url = f"/api/miner-packages/{package_id}"
    headers = {**api.headers, **BINARY}
    listed = api.client.get("/api/miner-packages", headers=api.headers).json()[0]
    assert listed["storage_missing"] is True
    assert api.client.delete(url, headers=api.headers).status_code == 409
    assert post_package(api).status_code == 409
    operator = create_user(api.client, api.token, "storage-operator", "operator")
    assert api.client.post(url + "/repair", headers={**auth(operator), **BINARY},
                           content=PAYLOAD).status_code == 403
    for invalid in (PAYLOAD[:-1], b"x" * len(PAYLOAD)):
        assert api.client.post(url + "/repair", headers=headers, content=invalid).status_code == 422
        assert not target.exists() and not list(api.root.glob("*.repairing"))
    repaired = api.client.post(url + "/repair", headers=headers, content=PAYLOAD)
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["sha256"] == hashlib.sha256(PAYLOAD).hexdigest()
    assert record(api, package_id) == package and target.read_bytes() == PAYLOAD
    assert api.client.post(url + "/repair", headers=headers, content=PAYLOAD).status_code == 409
    assert api.client.get("/api/miner-packages", headers=api.headers).json()[0]["storage_missing"] is False
    with api.database.connection() as db:
        assert db.execute("SELECT miner_package_id FROM flight_sheets WHERE id='flight'").fetchone()[0] == package_id


def test_orphan_reuse_requires_exact_bytes_and_exclusive_ownership(api):
    package_id, target = upload(api)
    with api.database.connection() as db:
        db.execute("DELETE FROM miner_packages WHERE id=?", (package_id,))
    assert post_package(api, b"y" * len(PAYLOAD)).status_code == 409
    assert target.read_bytes() == PAYLOAD and record(api, package_id) is None
    assert upload(api) == (package_id, target)
    extra = target.with_name("other")
    extra.write_bytes(b"other")
    url = f"/api/miner-packages/{package_id}"
    assert api.client.delete(url, headers=api.headers).status_code == 409
    assert target.read_bytes() == PAYLOAD and extra.read_bytes() == b"other"
    extra.unlink()
    other = api.root / "linked"
    os.link(target, other)
    assert api.client.delete(url, headers=api.headers).status_code == 409
    other.unlink()
    target.rename(other)
    target.symlink_to(other)
    assert api.client.delete(url, headers=api.headers).status_code == 409
    assert other.read_bytes() == PAYLOAD and record(api, package_id)


@pytest.mark.parametrize("failure", ["rename", "audit"])
def test_removal_failure_keeps_record_and_bytes(api, monkeypatch, failure):
    package_id, target = upload(api)
    saved = record(api, package_id)
    original_rename = Path.rename
    original_audit = main.Database.audit

    def rename(path, destination):
        if path == target.parent and failure == "rename":
            raise PermissionError("injected busy directory")
        return original_rename(path, destination)

    def audit(db, **kwargs):
        if kwargs["action"] == "miner_package_deleted" and failure == "audit":
            raise HTTPException(500, "injected transaction failure")
        return original_audit(db, **kwargs)

    monkeypatch.setattr(Path, "rename", rename)
    monkeypatch.setattr(main.Database, "audit", staticmethod(audit))
    response = api.client.delete(f"/api/miner-packages/{package_id}", headers=api.headers)
    assert response.status_code == 500, response.text
    assert record(api, package_id) == saved and target.read_bytes() == PAYLOAD
    assert not list(api.root.glob(".retired-*"))
    assert main._retry_miner_retirements(api.database, api.settings) == 0


@pytest.mark.parametrize("operation", ["unlink", "rmdir"])
def test_cleanup_retry_only_removes_committed_isolation(api, monkeypatch, operation):
    package_id, target = upload(api)
    original = getattr(Path, operation)

    def busy(path, *args, **kwargs):
        if any(part.startswith(".retired-") for part in path.parts):
            raise PermissionError("injected busy file")
        return original(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, operation, busy)
        response = api.client.delete(f"/api/miner-packages/{package_id}", headers=api.headers)
        assert response.status_code == 200 and response.json()["status"] == "cleanup_pending"
        assert record(api, package_id) is None and not target.exists()
        assert main._retry_miner_retirements(api.database, api.settings) == 0

    retired, = api.root.glob(".retired-*")
    assert upload(api) == (package_id, target)
    unrelated = api.root / (".retired-" + "f" * 32)
    unrelated.mkdir()
    if operation == "unlink":
        outside = api.root / "outside"
        os.link(retired / target.name, outside)
        assert main._retry_miner_retirements(api.database, api.settings) == 0
        assert outside.read_bytes() == PAYLOAD
        outside.unlink()
    assert main._retry_miner_retirements(api.database, api.settings) == 1
    assert main._retry_miner_retirements(api.database, api.settings) == 0
    assert unrelated.exists() and not retired.exists()
    assert target.read_bytes() == PAYLOAD and record(api, package_id)


def test_shared_volume_budget_only_charges_unwritten_bytes(tmp_path, monkeypatch):
    agent, miner = tmp_path / "agent", tmp_path / "miner"
    agent.mkdir()
    miner.mkdir()
    disk = SimpleNamespace(free=main._PACKAGE_FREE_FLOOR + 100)
    monkeypatch.setattr(main.shutil, "disk_usage", lambda _: disk)
    with main._package_budget(agent) as one:
        one(80)
        disk.free -= 30
        one(50)
        with main._package_budget(miner) as two:
            two(20)
            with pytest.raises(HTTPException) as insufficient:
                two(21)
            assert insufficient.value.status_code == 507
        one(70)
    with pytest.raises(HTTPException) as full:
        with main._package_budget(miner) as reserve:
            reserve(70)
            raise OSError(errno.ENOSPC, "injected write failure")
    assert full.value.status_code == 507 and not main._PACKAGE_OUTSTANDING


def test_upload_and_import_storage_limits_and_staging_cleanup(api, monkeypatch):
    disk = SimpleNamespace(free=main._PACKAGE_FREE_FLOOR + len(PAYLOAD) - 1)
    monkeypatch.setattr(main.shutil, "disk_usage", lambda _: disk)
    assert post_package(api).status_code == 507
    response = api.client.post("/api/agent-releases/upload", content=PAYLOAD,
                               headers={**api.headers, **BINARY},
                               params={"version": "1.2.3", "file_name": "agent.zip"})
    assert response.status_code == 507, response.text
    disk.free += 10
    assert post_package(api, iter([PAYLOAD])).status_code == 507

    def download(url, destination, *, storage_check, **kwargs):
        storage_check(len(PAYLOAD))
        destination.write_bytes(PAYLOAD)
        disk.free = main._PACKAGE_FREE_FLOOR - 1
        storage_check(0)
        pytest.fail("mid-transfer free-space drop should have aborted")

    monkeypatch.setattr(main, "_download_https_package", download)
    response = api.client.post("/api/miner-packages/import", headers=api.headers, json={
        "name": "fixture", "version": "1.2.3", "archive_type": "zip",
        "download_url": "https://packages.example.test/fixture.zip",
    })
    assert response.status_code == 507, response.text
    assert not main._PACKAGE_OUTSTANDING
    assert not list(api.root.iterdir()) and not list((api.settings.data_dir / "agent-releases").iterdir())
