"""Server-side revocation is durable but scoped to a single session."""
import time

import pytest
from fastapi.testclient import TestClient

from controller_test_support import auth, controller_settings_kwargs, create_user, login
from server.auth import create_session_token, verify_session_token
from server.config import Settings
from server.main import _prune_revoked_sessions, _revocation_key, create_app


def settings_for(tmp_path):
    return Settings(**controller_settings_kwargs(tmp_path))


def issue(web):
    s = web.app.state.settings
    return login(web, s.admin_username, s.admin_password)


@pytest.mark.parametrize("role", ["admin", "operator", "viewer"])
def test_revokes_only_the_calling_token_and_all_its_copies(tmp_path, role):
    settings = settings_for(tmp_path)
    with TestClient(create_app(settings)) as web:
        admin = issue(web)
        if role == "admin":
            first, second = admin, issue(web)
        else:
            first = create_user(web, admin, role, role)
            second = login(web, role, f"long-enough-password-for-{role}")
        assert first != second
        copy = auth(first)
        assert web.get("/api/auth/me", headers=copy).status_code == 200
        response = web.post("/api/auth/logout", headers=auth(first))
        assert response.status_code == 200 and response.json() == {"status": "ok"}
        assert "no-store" in response.headers["cache-control"]
        assert "set-cookie" not in response.headers
        for path in ("/api/auth/me", "/api/agents", "/static/index.html",
                     "/static/app.js", "/api/docs", "/openapi.json"):
            assert web.get(path, headers=copy).status_code == 401
            assert web.get(path, headers=auth(second)).status_code == 200
        assert web.post("/api/auth/logout", headers=copy).status_code == 401
        with web.app.state.db.connection() as db:
            events = db.execute(
                "SELECT * FROM audit_logs WHERE action='session_revoked'"
            ).fetchall()
            records = db.execute(
                "SELECT * FROM controller_preferences WHERE key GLOB 'auth.revoked:*'"
            ).fetchall()
            assert len(events) == len(records) == 1
            assert records[0]["key"] == _revocation_key(first)
            assert int(records[0]["value"]) == verify_session_token(first, settings.secret_key)["exp"]
            for row in (*events, *records):
                assert first not in str(tuple(row))
                assert second not in str(tuple(row))
    with TestClient(create_app(settings_for(tmp_path))) as reopened:
        assert reopened.get("/api/auth/me", headers=copy).status_code == 401
        assert reopened.get("/api/auth/me", headers=auth(second)).status_code == 200


def test_anonymous_invalid_and_expired_logout_are_not_revocations(tmp_path):
    settings = settings_for(tmp_path)
    with TestClient(create_app(settings)) as web:
        active = issue(web)
        payload = verify_session_token(active, settings.secret_key)
        expired = create_session_token(payload, settings.secret_key, -1)
        for h in ({}, auth("malformed"), auth(expired)):
            r = web.post("/api/auth/logout", headers=h)
            assert r.status_code == 401 and "no-store" in r.headers["cache-control"]
        assert web.get("/api/auth/logout", headers=auth(active)).status_code == 405
        assert web.post("/api/auth/logout", json={"token": active}).status_code == 401
        assert web.get("/api/auth/me", headers=auth(active)).status_code == 200
        with web.app.state.db.connection() as db:
            assert not db.execute(
                "SELECT 1 FROM controller_preferences WHERE key GLOB 'auth.revoked:*'"
            ).fetchone()


def test_expired_revocations_are_pruned_in_bounded_batches(tmp_path):
    settings = settings_for(tmp_path)
    with TestClient(create_app(settings)) as web:
        active = issue(web)
        payload = verify_session_token(active, settings.secret_key)
        assert web.post("/api/auth/logout", headers=auth(active)).status_code == 200
        now = int(time.time())
        with web.app.state.db.connection() as db:
            db.executemany(
                "INSERT INTO controller_preferences(key,value,updated_by,updated_at) VALUES(?,?,?,?)",
                [(f"auth.revoked:{i:064x}", str(now), payload["uid"], "2026-01-01") for i in range(300)]
                + [("workload:test", "0", payload["uid"], "2026-01-01")],
            )
            assert _prune_revoked_sessions(db, now) == 256
            assert _prune_revoked_sessions(db, now) == 44
            assert _prune_revoked_sessions(db, now) == 0
            assert db.execute("SELECT value FROM controller_preferences WHERE key='workload:test'").fetchone()[0] == "0"
        assert web.get("/api/auth/me", headers=auth(active)).status_code == 401
