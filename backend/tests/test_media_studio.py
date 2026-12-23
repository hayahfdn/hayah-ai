"""The link to the media studio: off by default, order lookup, progress, final video, delivery, AI limit, WhatsApp split."""
import hashlib
import hmac
import io
import json

import jwt
import pytest
from sqlalchemy import select

from app.models import (
    AuditLog, DeliveryConfirmation, FinalVideo, Job, MediaAsset, Project, Sacrifice, UsageRecord, User, VideoStatus,
)
from tests.conftest import login

TOKEN = "t" * 40
H = {"Authorization": f"Bearer {TOKEN}"}
MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"


@pytest.fixture
def on(monkeypatch):
    from app.config import get_settings
    s = get_settings()
    monkeypatch.setattr(s, "media_url", "http://media:8080")
    monkeypatch.setattr(s, "media_token", TOKEN)
    return s


@pytest.fixture
def well(seeded, db):
    p = db.scalar(select(Project).where(Project.well_id == 9001))
    p.is_sample = False
    p.video_status = VideoStatus.none
    db.commit()
    return p


def send(client, p, data=MP4, product="wells"):
    return client.put(f"/internal/media/orders/{product}/{p.id}/final-video", content=data, headers=H,
                      params={"sha256": hashlib.sha256(data).hexdigest(), "approved_by": "Dana"})


def test_off_by_default(client, admin):
    assert client.get("/api/nav", headers=admin).json()["media_studio"] is False
    assert client.post("/api/media-studio/ticket", headers=admin).status_code == 404
    assert client.get("/internal/media/orders/wells", headers=H).status_code == 404


def test_token_and_ticket(client, admin, on, db):
    assert client.get("/internal/media/orders/wells").status_code == 401
    assert client.get("/internal/media/orders/wells", headers={"Authorization": "Bearer x"}).status_code == 401
    assert client.get("/api/nav", headers=admin).json()["media_studio"] is True
    t = client.post("/api/media-studio/ticket", headers=admin).json()["ticket"]
    c = jwt.decode(t, TOKEN, algorithms=["HS256"])
    assert c["purpose"] == "media_studio" and c["exp"] - c["iat"] == 60
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {t}"}).status_code == 401  # not a login
    who = client.get(f"/internal/media/people/{c['sub']}", params={"tv": c["tv"]}, headers=H).json()
    assert who["role"] == "admin"
    u = db.get(User, int(c["sub"]))
    u.is_active = False
    db.commit()
    assert client.get(f"/internal/media/people/{c['sub']}", params={"tv": c["tv"]}, headers=H).status_code == 403


@pytest.mark.parametrize("who", ["contractor", "maint", "viewer"])
def test_other_roles_have_no_access(client, seeded, on, db, who):
    u = db.scalar(select(User).where(User.email.like(f"{who}%")))
    if not u:
        pytest.skip("no such demo user")
    h = login(client, u.email)
    assert client.post("/api/media-studio/ticket", headers=h).status_code == 403
    assert client.get("/api/nav", headers=h).json()["media_studio"] is False


def test_orders_without_money(client, on, well, db):
    r = client.get("/internal/media/orders/wells", params={"number": 9001}, headers=H).json()
    assert len(r) == 1 and r[0]["order_id"] == well.id and r[0]["delivery"] in ("open", "delivered", "pending")
    assert not any(w in json.dumps(r) for w in ("cost", "price", "amount", "payment"))
    assert client.get("/internal/media/orders/wells", params={"number": 123456}, headers=H).json() == []  # never created
    assert client.get("/internal/media/orders/wells", headers=H).json() == r  # samples are left out
    assert client.get("/internal/media/orders/water", headers=H).status_code == 404


def test_progress_once_and_protects_the_order(client, on, well, db):
    b = {"key": "received:1", "summary": "وصلت المواد", "step": "received"}
    url = f"/internal/media/orders/wells/{well.id}/progress"
    assert client.post(url, json=b, headers=H).json() == {"added": True}
    assert client.post(url, json=b, headers=H).json() == {"added": False}
    db.refresh(well)
    assert well.video_status.value == "raw_received"
    from app.services.workbook_replace import attached_work
    assert attached_work(db, [well], [])[0][well.id]  # a workbook upload will not delete it


def test_sacrifice_progress_protects_it(client, on, seeded, db):
    s = Sacrifice(sacrifice_no=77001, donor_name="x")
    db.add(s)
    db.commit()
    from app.services.workbook_replace import attached_work
    assert not attached_work(db, [], [s])[1]
    url = f"/internal/media/orders/sacrifices/{s.id}/progress"
    assert [client.post(url, json={"key": "received:1", "summary": "a"}, headers=H).json()["added"] for _ in range(2)] == [True, False]
    assert attached_work(db, [], [s])[1] == {s.id: ["media studio"]}


def test_final_video(client, admin, on, well, db):
    before = well.delivery_status
    r = send(client, well)
    assert r.status_code == 200 and r.json()["status"] == "ready_for_delivery"
    assert send(client, well).json() == r.json()  # repeating changes nothing
    assert len(list(db.scalars(select(MediaAsset).where(MediaAsset.source == "media_studio")))) == 1
    d = client.get("/api/videos/order/well/9001", headers=admin).json()
    assert d["uploaded_by"] == "Media studio (Dana)" and d["status"] == "ready_for_delivery"
    r2 = send(client, well, MP4 + b"v2")  # a new edit replaces the studio's own video
    assert r2.status_code == 200 and r2.json()["media_id"] != r.json()["media_id"]
    db.refresh(well)
    assert well.delivery_status == before  # a finished video never delivers an order
    client.post("/api/videos/order/well/9001/status", json={"to": "sent_to_customer"}, headers=admin)
    assert send(client, well, MP4 + b"v3").status_code == 409


def test_never_replaces_a_persons_video(client, admin, on, well, db):
    up = client.post("/api/videos/order/well/9001", files={"file": ("a.mp4", io.BytesIO(MP4 + b"mine"), "video/mp4")}, headers=admin)
    assert up.status_code == 201
    assert send(client, well).status_code == 409
    assert db.scalar(select(FinalVideo.current_media_id)) == up.json()["current_media_id"]


def test_delivery_needs_a_manager(client, manager, on, well, db):
    from app.models import DeliveryStatus
    well.delivery_status = DeliveryStatus.not_ready
    db.commit()
    b = {"at": "2026-12-20T22:30:00Z", "day": "2026-12-21", "ref": "wamid.1", "sender": "Ali", "phone": "9627"}
    url = f"/internal/media/orders/wells/{well.id}/delivery"
    assert [client.post(url, json=b, headers=H).json()["state"] for _ in range(2)] == ["pending", "pending"]
    dc = db.scalars(select(DeliveryConfirmation).where(DeliveryConfirmation.source == "media_studio")).one()
    assert str(dc.delivery_date) == "2026-12-21" and "22:30" in dc.notes and dc.sender_name == "Ali"
    db.refresh(well)
    assert well.delivery_status.value == "not_ready"
    pending = client.get("/api/delivery", headers=manager)
    assert pending.status_code == 200, pending.text
    from app.services import delivery
    delivery.decide(db, dc, approve=False, actor=db.scalar(select(User).where(User.email == "manager@hayah.local")), note="no")
    db.commit()
    assert client.get("/internal/media/orders/wells", params={"number": 9001}, headers=H).json()[0]["delivery"] == "rejected"
    assert client.post(url, json=b, headers=H).json()["state"] == "rejected"  # the same message does not come back
    assert client.post(url, json={**b, "ref": "wamid.2"}, headers=H).json()["state"] == "pending"


def test_ai_limit_is_shared(client, on, seeded, db, monkeypatch):
    from app.services.settings_store import get_setting, set_setting
    monkeypatch.setattr(on, "anthropic_api_key", "sk-test")
    set_setting(db, "ai", {**get_setting(db, "ai"), "ai_enabled": False})
    db.commit()
    assert client.get("/internal/media/ai", headers=H).json()["reason"] == "off"
    set_setting(db, "ai", {**get_setting(db, "ai"), "ai_enabled": True, "monthly_budget_usd": 5})
    db.commit()
    assert client.get("/internal/media/ai", headers=H).json() == {"key": "sk-test", "left_usd": 5.0, "reason": ""}
    client.post("/internal/media/ai/usage", json={"operation": "inspection", "model": "m", "cost_usd": 5.01, "ref": "1"}, headers=H)
    assert db.scalar(select(UsageRecord.operation)) == "media_inspection"
    assert client.get("/internal/media/ai", headers=H).json() == {"key": "", "left_usd": 0.0, "reason": "limit"}


def test_whatsapp_split(client, on, seeded, db, monkeypatch):
    def body(phone, mid):
        return {"object": "whatsapp_business_account", "entry": [{"id": "W", "changes": [{"field": "messages", "value": {
            "metadata": {"phone_number_id": phone}, "contacts": [], "messages": [
                {"from": "962790000000", "id": mid, "timestamp": "1700000000", "type": "text", "text": {"body": "hi"}}]}}]}]}

    def post(b):
        raw = json.dumps(b).encode()
        sig = "sha256=" + hmac.new(b"app-secret", raw, hashlib.sha256).hexdigest()
        return client.post("/webhooks/whatsapp", content=raw, headers={"X-Hub-Signature-256": sig})
    jobs = lambda: [j.payload for j in db.scalars(select(Job).where(Job.kind == "media_whatsapp"))]  # noqa: E731
    assert post(body("555", "a")).json() == {"received": 1} and jobs() == []  # no number set: nothing changes
    monkeypatch.setattr(on, "media_whatsapp_phone_id", "555")
    assert post(body("555", "b")).json() == {"received": 0}
    assert jobs()[0]["payload"]["entry"][0]["changes"][0]["value"]["messages"][0]["id"] == "b"
    assert post(body("777", "c")).json() == {"received": 1} and len(jobs()) == 1
    assert client.post("/webhooks/whatsapp", content=b"{}", headers={"X-Hub-Signature-256": "sha256=0"}).status_code == 401
