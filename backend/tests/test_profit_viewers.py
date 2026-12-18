"""Hayah, 18 Dec 2026: profit is visible only to Ghazi and Hayah, not to other managers, employees or contractors."""
from tests.conftest import login


def test_only_profit_viewers_open_financial_summary(client, admin, seeded):
    assert client.get("/api/finance/summary", headers=admin).status_code == 200
    for email in ("manager@hayah.local", "staff@hayah.local", "p1@hayah.local", "viewer@hayah.local", "maint@hayah.local"):
        r = client.get("/api/finance/summary", headers=login(client, email))
        assert r.status_code == 403, email


def test_me_says_who_sees_profit(client, admin, manager):
    assert client.get("/api/auth/me", headers=admin).json()["can_see_profit"] is True
    assert client.get("/api/auth/me", headers=manager).json()["can_see_profit"] is False


def test_other_managers_see_no_cost_like_employees(client, admin, manager):
    """Hayah chose (18 Dec 2026): other managers see the selling price only, like employees."""
    def items(h):
        rows = client.get("/api/projects", headers=h).json()
        return rows["items"] if isinstance(rows, dict) else rows
    assert any(p["cost"] is not None for p in items(admin))
    assert all(p["cost"] is None for p in items(manager)) and any(p["sale_amount"] for p in items(manager))
    assert client.get("/api/projects/9001", headers=manager).json()["cost"] is None
    assert all(s["cost"] is None for s in client.get("/api/sacrifices", headers=manager).json())
    # cannot write a cost either, but can still edit other fields and confirm a sacrifice delivery
    assert client.patch("/api/projects/9001", headers=manager, json={"cost": "1.00"}).status_code == 403
    assert client.patch("/api/projects/9001", headers=manager, json={"notes": "ok"}).status_code == 200
    no = client.get("/api/sacrifices", headers=manager).json()[0]["sacrifice_no"]
    assert client.patch(f"/api/sacrifices/{no}", headers=manager, json={"cost": "1.00"}).status_code == 403
    assert client.patch(f"/api/sacrifices/{no}", headers=manager, json={"delivery_date": "2026-12-01"}).status_code == 200
    # money pages: Ghazi and Hayah only
    for url in ("/api/finance/workbook", "/api/finance/accounts", "/api/finance/accounts/WISE/ledger",
                "/api/finance/contractors/PAK1/ledger", "/api/finance/transactions", "/api/wise/status", "/api/projects/export.csv"):
        assert client.get(url, headers=manager).status_code == 403, url
        assert client.get(url, headers=admin).status_code == 200, url


def test_profit_viewer_can_pass_it_on_and_others_cannot(client, admin, db):
    from app.models import Role, User
    users = client.get("/api/users", headers=admin).json()
    mgr = next(u for u in users if u["email"] == "manager@hayah.local")
    # a second super admin without the switch cannot hand out profit, not even to themselves
    other = User(email="boss2@hayah.local", full_name="Other Admin", role=Role.super_admin,
                 password_hash=db.scalar(db.query(User.password_hash).filter_by(email="admin@hayah.local").statement))
    db.add(other); db.commit()
    h2 = login(client, "boss2@hayah.local")
    assert client.patch(f"/api/users/{other.id}", headers=h2, json={"can_see_profit": True}).status_code == 403
    assert client.patch(f"/api/users/{mgr['id']}", headers=h2, json={"can_see_profit": True}).status_code == 403
    # Hayah (demo admin) gives it to Ghazi (demo manager)
    r = client.patch(f"/api/users/{mgr['id']}", headers=admin, json={"can_see_profit": True})
    assert r.status_code == 200 and r.json()["can_see_profit"] is True
    hm = login(client, "manager@hayah.local")
    assert client.get("/api/finance/summary", headers=hm).status_code == 200
    # cannot remove your own profit access by mistake
    me = client.get("/api/auth/me", headers=admin).json()
    assert client.patch(f"/api/users/{me['id']}", headers=admin, json={"can_see_profit": False}).status_code == 422


def test_help_assistant_keeps_profit_from_other_managers(db, seeded):
    from app.models import User
    from app.services.help_chat import _system
    admin = db.query(User).filter_by(email="admin@hayah.local").one()
    mgr = db.query(User).filter_by(email="manager@hayah.local").one()
    assert "You may discuss money, costs and profit." in _system(admin)[0]["text"]
    t = _system(mgr)[0]["text"]
    assert "never cost" in t and "You may discuss money, costs and profit." not in t
    from app.services.help_chat import lookup_well
    assert "cost_usd" not in lookup_well(db, mgr, 9001) and "cost_usd" in lookup_well(db, admin, 9001)


def test_migration_rule_picks_first_admin_and_ghazi(db):
    """The 0020 rule: first super admin + managers named Ghazi / غازي; not staff named Ghazi."""
    from sqlalchemy import text
    from app.models import Role, User
    for i, (name, email, role) in enumerate([("Hayah", "owner@x.org", Role.super_admin), ("Ghazi A.", "g@x.org", Role.operations_manager),
                                             ("غازي", "g2@x.org", Role.super_admin), ("Mohammed", "m@x.org", Role.super_admin),
                                             ("Ghazi staff", "gs@x.org", Role.staff)]):
        db.add(User(email=email, full_name=name, role=role, password_hash="x"))
        db.flush()
    db.execute(text("UPDATE users SET can_see_profit = false"))
    import importlib.util, pathlib
    path = next(pathlib.Path(__file__).resolve().parents[1].glob("alembic/versions/*_0020_profit_viewers.py"))
    src = path.read_text()
    sql = src.split('op.execute(\n        "', 1)[1].split('")', 1)[0].replace('"\n        "', "")
    db.execute(text(sql))
    got = {u.full_name for u in db.query(User).filter_by(can_see_profit=True)}
    assert got == {"Hayah", "Ghazi A.", "غازي"}
    db.rollback()
