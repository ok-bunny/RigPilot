"""Separate the public sign-in form from the authenticated console and API reference."""

import base64
import hashlib
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from controller_test_support import auth, controller_settings_kwargs, create_user, login
from server.auth import create_session_token, verify_session_token
from server.config import Settings
from server.main import create_app


STATIC = Path(__file__).resolve().parents[1] / "server" / "static"
PRIVATE = ("index.html", "theme-init.js", "styles.css", "pci-identity-data.js", "app.js")
PROTECTED = tuple("/static/" + name for name in PRIVATE) + ("/api/docs", "/openapi.json")
BUSINESS = re.compile(
    r"矿场|矿工|矿池|矿机|挖矿|算力|超频|飞行表|钱包|显卡|miner|mining|hashrate|wallet|stratum|overclock",
    re.IGNORECASE,
)


@pytest.fixture
def web(tmp_path):
    settings = Settings(**controller_settings_kwargs(tmp_path), require_https_for_agents=True)
    with TestClient(create_app(settings), base_url="https://console.example.test") as client:
        yield client


def admin_token(web):
    settings = web.app.state.settings
    return login(web, settings.admin_username, settings.admin_password)


def assert_private(response):
    directives = {x.strip() for x in response.headers["cache-control"].split(",")}
    assert {"no-store", "private"} <= directives
    assert response.headers["pragma"] == "no-cache"
    assert "set-cookie" not in response.headers


def test_only_neutral_login_assets_are_public(web):
    home = web.get("/")
    assert home.status_code == 200 and home.content == (STATIC / "login.html").read_bytes()
    assert_private(home)
    assert re.search(r'<form\b', home.text, re.I)
    assert re.search(r'<input\b[^>]*type=["\']password["\']', home.text, re.I)
    assert not re.search(r'\son[a-z]+\s*=', home.text, re.I)
    scripts = re.findall(r'<script\b([^>]*)>(.*?)</script>', home.text, re.I | re.S)
    assert len(scripts) == 1 and '/static/login.js' in scripts[0][0] and not scripts[0][1].strip()
    assert "/static/login.css" in home.text
    assert not any("/static/" + name in home.text for name in PRIVATE)
    assert not BUSINESS.search(home.text)
    for name in ("login.js", "login.css", "favicon.svg"):
        response = web.get("/static/" + name)
        assert response.status_code == 200 and response.content == (STATIC / name).read_bytes()
        assert not BUSINESS.search(response.text)
        assert response.headers["x-content-type-options"] == "nosniff"
    assert "/api/auth/login" in web.get("/static/login.js").text
    assert web.get("/static/login.html").status_code == 404


def test_login_csp_permits_only_exact_console_script_text(web):
    csp = web.get("/").headers["content-security-policy"]
    script, = [part.strip() for part in csp.split(";") if part.strip().startswith("script-src ")]
    expected = {"'self'"}
    for name in ("app.js", "pci-identity-data.js"):
        text = (STATIC / name).read_bytes().decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
        expected.add("'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'")
    assert set(script.split()[1:]) == expected
    assert "'unsafe-eval'" not in csp and "script-src-elem" not in csp
    assert "frame-ancestors 'none'" in csp and "base-uri 'none'" in csp
    assert "object-src 'none'" in csp and "connect-src 'self'" in csp


def test_static_auth_cannot_be_bypassed_with_request_metadata(web):
    valid = admin_token(web)
    claims = verify_session_token(valid, web.app.state.settings.secret_key)
    expired = create_session_token(claims, web.app.state.settings.secret_key, -1)
    for path in PROTECTED:
        for headers in ({}, auth("invalid"), auth(expired), {"If-None-Match": "*", "Range": "bytes=0-5"}):
            response = web.get(path, headers=headers)
            assert response.status_code == 401
            assert_private(response)
            assert {"etag", "last-modified", "content-range"}.isdisjoint(response.headers)
            assert not BUSINESS.search(response.text)
        assert web.head(path).status_code == 401
        assert web.get(path, params={"token": valid}, headers={"Cookie": f"token={valid}"}).status_code == 401
    for path in (
        "/static/.keep", "/static/.env", "/static/app.js.map", "/static/%2e%2e/main.py",
        "/static/%2e%2e%2fauth.py", "/static/login.js%5c..%5capp.js",
        "/static/login.js/app.js", "/static/APP.JS", "/docs", "/redoc", "/docs/oauth2-redirect",
    ):
        for headers in ({}, auth(valid)):
            assert web.get(path, headers=headers, follow_redirects=False).status_code == 404
    assert web.get("/static/login.js?filename=app.js").content == (STATIC / "login.js").read_bytes()


def test_login_and_session_lifecycle(web):
    settings = web.app.state.settings
    url = "/api/auth/login"
    for secret, code in (("", 422), ("this-is-wrong", 401)):
        response = web.post(url, json={"username": settings.admin_username, "password": secret})
        assert response.status_code == code and "token" not in response.json()
        assert_private(response)
    response = web.post(url, json={"username": settings.admin_username, "password": settings.admin_password})
    assert response.status_code == 200
    assert_private(response)
    data = response.json()
    assert set(data) == {"user", "token", "expires_in"} and data["token"]
    assert data["expires_in"] == settings.session_hours * 3600
    assert data["user"] == {"username": settings.admin_username, "role": "admin"}
    headers = auth(data["token"])
    assert web.get("/api/auth/me", headers=headers).json() == data["user"]
    assert web.get("/static/index.html", headers=headers).status_code == 200
    with web.app.state.db.connection() as db:
        db.execute("UPDATE users SET session_version=session_version+1 WHERE username=?", (settings.admin_username,))
    for path in PROTECTED:
        assert web.get(path, headers=headers).status_code == 401


def test_authorized_assets_and_documents_are_exact_and_private(web):
    admin = admin_token(web)
    viewer = create_user(web, admin, "login-preview-reader", "viewer")
    for token in (admin, viewer):
        headers = auth(token)
        for name in PRIVATE:
            path = "/static/" + name
            response = web.get(path + "?v=preview", headers=headers)
            assert response.status_code == 200 and response.content == (STATIC / name).read_bytes()
            assert_private(response)
            assert "authorization" in response.headers["vary"].lower()
            assert web.head(path, headers=headers).status_code == 200
        docs = web.get("/api/docs", headers=headers)
        assert docs.status_code == 200 and docs.headers["content-type"].startswith("text/html")
        assert "/api/agents" in docs.text and "<script" not in docs.text.lower()
        assert_private(docs)
        schema = web.get("/openapi.json", headers=headers)
        assert schema.status_code == 200 and schema.json()["paths"]["/api/agents"]["get"]
        assert_private(schema)
        assert web.get("/static/index.html").status_code == 401


def test_disabled_user_loses_asset_access(web):
    viewer = create_user(web, admin_token(web), "preview-disabled", "viewer")
    with web.app.state.db.connection() as db:
        db.execute("UPDATE users SET is_active=0 WHERE username='preview-disabled'")
    for path in PROTECTED:
        assert web.get(path, headers=auth(viewer)).status_code == 401


def test_health_and_agent_auth_are_independent_of_console_session(web):
    assert web.get("/api/health").json()["status"] == "ok"
    assert web.get("/api/agents").status_code == 401
    token = admin_token(web)
    enrollment = web.post(
        "/api/enrollment-tokens", headers=auth(token), json={"label": "login-preview", "ttl_minutes": 30}
    )
    assert enrollment.status_code == 200
    device = {"hostname": "preview.example.test", "os_family": "linux"}
    response = web.post("/api/agent/enroll", json={**device, "enrollment_token": enrollment.json()["token"]})
    assert response.status_code == 201
    enrolled = response.json()
    headers = {**auth(enrolled["agent_secret"]), "X-Agent-ID": enrolled["agent_id"]}
    beat = web.post("/api/agent/heartbeat", json=device, headers=headers)
    assert beat.status_code == 200 and "commands" in beat.json()
    assert_private(beat)
    assert web.get("/static/app.js", headers=headers).status_code == 401
    assert web.get("/openapi.json", headers=headers).status_code == 401
