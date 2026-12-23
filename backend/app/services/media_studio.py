"""The media studio: footage intake, inspection, editing and quality check, in its own container (media/).

This system stays the source of truth. The studio looks orders up here, reports its progress to the
order's timeline, and hands over the finished video and the delivery message. Rules kept here:
- An order that does not exist is never created.
- Orders are linked by their internal id, because their numbers can change (workbook upload).
- A final video that a person uploaded, or one already sent to the customer, is never replaced.
- A delivery message only makes a pending confirmation. A manager approves it, as for every other one.
- The monthly AI limit covers the studio too.
"""
from __future__ import annotations

import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import BinaryIO

import httpx
import jwt
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.deps import PROJECT_CREATORS
from app.models import (
    ApprovalStatus, AuditLog, DeliveryConfirmation, DeliveryStatus, FinalVideo, FinalVideoStatus, MediaAsset, Project, ProjectEvent,
    Role, Sacrifice, UsageRecord, User, VideoStatus,
)
from app.services import delivery as dsvc, final_video as fv
from app.services.audit import audit
from app.services.jobs import enqueue, handler
from app.services.projects import add_event, queue_sheet_sync

SOURCE = "media_studio"
LABEL = "Media studio"
PROGRESS = "media_studio.progress"
TICKET_SECONDS = 60
STUDIO_ROLE = {Role.super_admin: "admin", Role.operations_manager: "manager", Role.staff: "staff"}
VIDEO_STEP = {"received": VideoStatus.raw_received, "editing": VideoStatus.processing, "review": VideoStatus.in_review}


def enabled() -> bool:
    s = get_settings()
    return bool(s.media_url) and len(s.media_token) >= 32


def check_token(header: str | None) -> None:
    if not enabled():
        raise HTTPException(404, "Not found")
    if not hmac.compare_digest((header or "").encode(), f"Bearer {get_settings().media_token}".encode()):
        raise HTTPException(401, "Unauthorized")


# ---------------------------------------------------------------- sign-in
def ticket(user: User) -> str:
    """A one-minute pass the browser hands to the studio, so nobody signs in twice. The studio accepts each one once."""
    now = datetime.now(timezone.utc)
    return jwt.encode({"purpose": "media_studio", "jti": secrets.token_urlsafe(16), "iat": now,
                       "exp": now + timedelta(seconds=TICKET_SECONDS), "tv": user.token_version, "sub": str(user.id)},
                      get_settings().media_token, algorithm="HS256")


def person(db: Session, user_id: int, token_version: int) -> dict:
    """Who this is now. Asked again while they work, so a blocked person loses access here too."""
    u = db.get(User, user_id)
    if not u or not u.is_active or u.token_version != token_version or u.role not in PROJECT_CREATORS:
        raise HTTPException(403, "No access")
    return {"id": u.id, "name": u.full_name, "role": STUDIO_ROLE[u.role]}


# ---------------------------------------------------------------- orders
def _model(product: str):
    if product not in ("wells", "sacrifices"):
        raise HTTPException(404, "This product is not linked yet")
    return Project if product == "wells" else Sacrifice


def _query(product: str):
    M = _model(product)
    q = select(M).where(M.is_sample.is_(False))
    return q.where(Project.merged_into_id.is_(None)) if M is Project else q


def order_by_id(db: Session, product: str, order_id: int):
    rec = db.scalar(_query(product).where(_model(product).id == order_id))
    if not rec:
        raise HTTPException(404, "No such order")
    return rec


def order_by_number(db: Session, product: str, number: int):
    M = _model(product)
    return db.scalar(_query(product).where((M.well_id if M is Project else M.sacrifice_no) == number))


def _delivery_state(db: Session, rec) -> str:
    if rec.delivery_status == DeliveryStatus.delivered:
        return "delivered"
    last = isinstance(rec, Project) and db.scalar(
        select(DeliveryConfirmation.status).where(DeliveryConfirmation.project_id == rec.id)
        .order_by(DeliveryConfirmation.id.desc()).limit(1))
    return {ApprovalStatus.pending: "pending", ApprovalStatus.rejected: "rejected"}.get(last, "open")


def _row(rec, has_video: bool, delivery: str) -> dict:
    """Only what the studio needs: no prices, costs or payment details."""
    well = isinstance(rec, Project)
    return {"order_id": rec.id, "product": "wells" if well else "sacrifices", "number": str(fv.number(rec)),
            "customer": (rec.customer_name if well else rec.donor_name) or "", "phone": rec.customer_phone_e164 or "",
            "country": ((rec.country if well else rec.contractor and rec.contractor.country) or ""),
            "contractor": rec.contractor.name if rec.contractor else "", "ordered": rec.order_date, "delivery": delivery,
            "delivered": rec.delivery_date if delivery == "delivered" else None, "has_video": has_video}


def order(db: Session, rec) -> dict:
    v = fv.get(db, rec)
    return _row(rec, bool(v and v.current_media_id) or bool(getattr(rec, "final_video_link", None)), _delivery_state(db, rec))


def orders(db: Session, product: str, after: int = 0, limit: int = 500) -> list[dict]:
    M = _model(product)
    recs = list(db.scalars(_query(product).where(M.id > after).order_by(M.id).limit(limit)))
    ids = [r.id for r in recs] or [-1]
    col = FinalVideo.project_id if M is Project else FinalVideo.sacrifice_id
    video = set(db.scalars(select(col).where(col.in_(ids), FinalVideo.current_media_id.is_not(None))))
    states: dict[int, str] = {}
    if M is Project:
        newest = select(func.max(DeliveryConfirmation.id)).where(DeliveryConfirmation.project_id.in_(ids)).group_by(DeliveryConfirmation.project_id)
        for pid, st in db.execute(select(DeliveryConfirmation.project_id, DeliveryConfirmation.status).where(DeliveryConfirmation.id.in_(newest))):
            states[pid] = {ApprovalStatus.pending: "pending", ApprovalStatus.rejected: "rejected"}.get(st, "open")
    return [_row(r, r.id in video or bool(getattr(r, "final_video_link", None)),
                 "delivered" if r.delivery_status == DeliveryStatus.delivered else states.get(r.id, "open")) for r in recs]


# ---------------------------------------------------------------- progress
def progress(db: Session, rec, *, key: str, summary: str, actor: str | None, step: str | None = None,
             raw_folder_url: str | None = None, maps_url: str | None = None) -> bool:
    """One line on the order's timeline (once per key). Also moves the order's video status forward."""
    if not isinstance(rec, Project):
        # Sacrifices have no timeline: the audit log keeps the line, under the internal id.
        if db.scalar(select(AuditLog.id).where(AuditLog.action == PROGRESS, AuditLog.entity_id == str(rec.id),
                                               AuditLog.after["key"].astext == key).limit(1)):
            return False
        audit(db, PROGRESS, "sacrifice_id", rec.id, actor_label=actor or LABEL, after={"key": key, "summary": summary[:500]})
        return True
    added = add_event(db, rec, "media_studio", source=SOURCE, actor_label=actor or LABEL, summary=summary[:500],
                      payload={k: v for k, v in {"step": step, "maps_url": maps_url, "raw_folder_url": raw_folder_url}.items() if v},
                      idempotency_key=key)
    if not added:
        return False
    if step in VIDEO_STEP and rec.video_status != VideoStatus.completed:
        rec.video_status = VIDEO_STEP[step]
    if raw_folder_url and not rec.raw_media_folder_url:
        rec.raw_media_folder_url = raw_folder_url
    queue_sheet_sync(db)
    return True


# ---------------------------------------------------------------- finished video
def receive_video(db: Session, rec, fh: BinaryIO, *, sha256: str, approved_by: str) -> dict:
    """Stores the studio's finished video as this order's final video, ready for delivery. Safe to repeat."""
    cur = fv.get(db, rec, lock=True)
    asset = db.get(MediaAsset, cur.current_media_id) if cur and cur.current_media_id else None
    label = f"{LABEL} ({approved_by})"
    if asset and asset.sha256 == sha256:
        if cur.status == FinalVideoStatus.uploaded:
            fv.set_status(db, rec, FinalVideoStatus.ready_for_delivery, None, label=label)
        return fv.data(db, rec)
    if asset and asset.source != SOURCE:
        raise HTTPException(409, "This order already has a final video that a person uploaded. It was not replaced.")
    if cur and cur.status == FinalVideoStatus.sent_to_customer:
        raise HTTPException(409, "The customer already received this order's video. It was not replaced.")
    fv.upload(db, rec, fh, filename=f"{fv.number(rec)}.mp4", mime_type="video/mp4", actor=None, source=SOURCE, label=label)
    fv.set_status(db, rec, FinalVideoStatus.ready_for_delivery, None, label=label)
    return fv.data(db, rec)


# ---------------------------------------------------------------- delivery message
def delivery_message(db: Session, rec, *, at: datetime, ref: str, sender: str, phone: str | None, zone_date) -> dict:
    """The delivery team's message becomes a pending confirmation with the message's own time. Safe to repeat."""
    if not isinstance(rec, Project):
        raise HTTPException(409, "Confirm the delivery of a sacrifice on its page")
    state = _delivery_state(db, rec)
    if state in ("delivered", "pending"):
        return {"state": state}
    key = f"media-delivery:{ref}"
    if db.scalar(select(ProjectEvent.id).where(ProjectEvent.idempotency_key == key)):
        return {"state": state}
    dc = dsvc.create_pending(db, rec, delivery_date=zone_date, source=SOURCE,
                             notes=f"Delivery message at {at.isoformat()} (reference {ref})")
    dc.sender_name, dc.sender_phone = sender[:200], (phone or None)
    add_event(db, rec, "media_studio", source=SOURCE, actor_label=sender, summary=f"رسالة تسليم من {sender}، بانتظار اعتماد المدير",
              payload={"confirmation_id": dc.id, "message_at": at.isoformat(), "reference": ref}, idempotency_key=key)
    return {"state": "pending"}


# ---------------------------------------------------------------- AI limit
def ai_access(db: Session) -> dict:
    """The key and what is left of this month's AI limit. The key travels only between the two containers."""
    from app.services.secrets_store import anthropic_key
    from app.services.settings_store import get_setting
    from app.services.usage import month_ai_cost
    s = get_settings()
    cfg = get_setting(db, "ai")
    limit = min(float(cfg.get("monthly_budget_usd", 0) or 0), s.ai_monthly_budget_max_usd)
    left = max(0.0, limit - month_ai_cost(db))
    if not cfg.get("ai_enabled"):
        return {"key": "", "left_usd": 0, "reason": "off"}
    key = anthropic_key(db)
    return {"key": key if left > 0 else "", "left_usd": round(left, 4), "reason": "" if key and left > 0 else "limit" if key else "no_key"}


def ai_used(db: Session, *, operation: str, model: str, cost_usd: float, units: dict, ref: str) -> None:
    db.add(UsageRecord(service="anthropic", operation=f"media_{operation}"[:60], units={"model": model, **units},
                       est_cost_usd=round(cost_usd, 6), ref=ref[:200]))


# ---------------------------------------------------------------- WhatsApp
def take_whatsapp(db: Session, payload: dict) -> dict:
    """Moves the messages of the studio's own number out of a (verified) webhook and passes them on.
    Everything else stays exactly as it arrived."""
    number = get_settings().media_whatsapp_phone_id
    if not enabled() or not number:
        return payload
    rest, mine = [], []
    for entry in payload.get("entry") or []:
        split: tuple[list, list] = ([], [])
        for change in entry.get("changes") or []:
            split[((change.get("value") or {}).get("metadata") or {}).get("phone_number_id") == number].append(change)
        if split[1]:
            mine.append({**entry, "changes": split[1]})
        if split[0] or not split[1]:
            rest.append({**entry, "changes": split[0]} if split[1] else entry)
    if mine:
        enqueue(db, "media_whatsapp", {"payload": {**payload, "entry": mine}})
    return {**payload, "entry": rest}


@handler("media_whatsapp")
def _forward(db: Session, payload: dict):
    s = get_settings()
    r = httpx.post(f"{s.media_url}/internal/whatsapp/verified", json=payload["payload"], timeout=20,
                   headers={"Authorization": f"Bearer {s.media_token}"})
    r.raise_for_status()
