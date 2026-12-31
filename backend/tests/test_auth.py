from tests.conftest import login


def test_login_and_me(client, seeded):
    h = login(client, "admin@hayah.local")
    r = client.get("/api/auth/me", headers=h)
    assert r.json()["role"] == "super_admin"


def test_wrong_password_rejected_and_audited(client, seeded, db):
    r = client.post("/api/auth/login", json={"email": "admin@hayah.local", "password": "nope"})
    assert r.status_code == 401
    from app.models import AuditLog
    assert db.query(AuditLog).filter_by(action="auth.login_failed").count() == 1


def test_login_rate_limited(client, seeded):
    codes = [client.post("/api/auth/login", json={"email": "x@hayah.local", "password": "bad"}).status_code
             for _ in range(12)]
    assert 429 in codes


def test_requires_token(client):
    assert client.get("/api/projects").status_code == 401
    assert client.get("/api/projects", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_role_permissions(client, seeded):
    viewer = login(client, "viewer@hayah.local")
    assert client.get("/api/projects", headers=viewer).status_code == 200
    assert client.patch("/api/projects/9003", json={"notes": "x"}, headers=viewer).status_code == 403
    assert client.post("/api/projects", json={"well_id": 5}, headers=viewer).status_code == 403
    assert client.get("/api/users", headers=viewer).status_code == 403
    maint = login(client, "maint@hayah.local")
    assert client.post("/api/projects", json={"well_id": 5}, headers=maint).status_code == 403


def test_contractor_sees_only_own_projects(client, seeded):
    h = login(client, "p1@hayah.local")
    wells = {p["well_id"] for p in client.get("/api/projects", headers=h).json()["items"]}
    assert wells == {9001, 9002, 9010}
    assert client.get("/api/projects/9003", headers=h).status_code == 404
    # may update construction progress on own project, but not commercial fields
    assert client.patch("/api/projects/9002", json={"notes": "pump installed"}, headers=h).status_code == 200
    assert client.patch("/api/projects/9002", json={"sale_amount": 1}, headers=h).status_code == 403


def test_admin_creates_user_and_revokes_sessions(client, admin):
    r = client.post("/api/users", headers=admin, json={"email": "new@hayah.local", "full_name": "New", "role": "viewer",
                                                       "password": "Weakpass"})
    assert r.status_code == 422
    r = client.post("/api/users", headers=admin, json={"email": "new@hayah.local", "full_name": "New", "role": "viewer",
                                                       "password": "Strong-Pass-99"})
    assert r.status_code == 201
    h = login(client, "new@hayah.local", "Strong-Pass-99")
    client.patch(f"/api/users/{r.json()['id']}", headers=admin, json={"is_active": False})
    assert client.get("/api/auth/me", headers=h).status_code == 401


def test_password_hash_never_returned(client, admin):
    assert "password_hash" not in client.get("/api/users", headers=admin).text


def test_one_sign_in_keeps_the_device_signed_in(client, seeded):
    login(client, "viewer@hayah.local")
    # Opening the system again: no token in the page, only the cookie.
    r = client.post("/api/auth/session")
    assert r.status_code == 200 and r.json()["user"]["email"] == "viewer@hayah.local"
    cookie = r.headers["set-cookie"]  # renewed on every opening
    assert "HttpOnly" in cookie and "SameSite=strict" in cookie and f"Max-Age={400 * 86400}" in cookie
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"}).status_code == 200
    # The cookie alone opens nothing else, so another site cannot act with it.
    assert client.get("/api/auth/me").status_code == 401


def test_still_signed_in_after_a_year_unused(client, seeded, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from app import security

    class LastYear(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.now(timezone.utc) - timedelta(days=365)
    monkeypatch.setattr(security, "datetime", LastYear)
    login(client, "viewer@hayah.local")
    monkeypatch.undo()
    assert client.post("/api/auth/session").status_code == 200


def test_sign_out_ends_the_device_session(client, seeded):
    login(client, "viewer@hayah.local")
    assert client.post("/api/auth/logout").status_code == 204
    assert client.post("/api/auth/session").status_code == 401


def test_disabling_a_user_ends_the_session_but_a_new_role_does_not(client, seeded):
    from fastapi.testclient import TestClient
    from app.main import app
    admin = login(TestClient(app), "admin@hayah.local")
    h = login(client, "viewer@hayah.local")
    uid = client.get("/api/auth/me", headers=h).json()["id"]
    client.patch(f"/api/users/{uid}", headers=admin, json={"role": "maintenance"})
    assert client.get("/api/auth/me", headers=h).json()["role"] == "maintenance"
    client.patch(f"/api/users/{uid}", headers=admin, json={"is_active": False})
    assert client.get("/api/auth/me", headers=h).status_code == 401
    assert client.post("/api/auth/session").status_code == 401
    client.patch(f"/api/users/{uid}", headers=admin, json={"is_active": True})
    assert client.post("/api/auth/session").status_code == 401  # the old session stays dead


def test_changing_own_password_keeps_only_this_device(client, seeded):
    from fastapi.testclient import TestClient
    from app.main import app
    other = TestClient(app)
    login(other, "viewer@hayah.local")
    h = login(client, "viewer@hayah.local")
    r = client.post("/api/auth/change-password", headers=h,
                    json={"current_password": "Demo-Pass-2026", "new_password": "Other-Pass-2027"})
    assert r.status_code == 200
    assert client.post("/api/auth/session").status_code == 200
    assert other.post("/api/auth/session").status_code == 401
