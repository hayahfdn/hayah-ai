"""Media studio: the page's sign-in, and the endpoints the studio's own container calls.

`/internal/media/...` is not under /api, so nginx never passes it on from the internet. It also needs the shared token.
"""
import tempfile
from datetime import date, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.deps import PROJECT_CREATORS, require_roles
from app.models import User
from app.services import media_studio as studio

router = APIRouter(prefix="/api/media-studio", tags=["media studio"])


@router.post("/ticket")
def ticket(user: User = Depends(require_roles(PROJECT_CREATORS))):
    if not studio.enabled():
        raise HTTPException(404, "The media studio is not switched on")
    return {"ticket": studio.ticket(user)}


def service(authorization: str | None = Header(None)) -> None:
    studio.check_token(authorization)


internal = APIRouter(prefix="/internal/media", dependencies=[Depends(service)], include_in_schema=False)


@internal.get("/people/{user_id}")
def person(user_id: int, tv: int, db: Session = Depends(get_db)):
    return studio.person(db, user_id, tv)


@internal.get("/orders/{product}")
def orders(product: str, number: int | None = None, after: int = 0, limit: int = Query(500, ge=1, le=1000), db: Session = Depends(get_db)):
    if number is not None:
        rec = studio.order_by_number(db, product, number)
        return [studio.order(db, rec)] if rec else []
    return studio.orders(db, product, after, limit)


class ProgressIn(BaseModel):
    key: str = Field(min_length=3, max_length=150)
    summary: str = Field(min_length=1, max_length=500)
    actor: str | None = Field(default=None, max_length=200)
    step: str | None = Field(default=None, max_length=30)
    raw_folder_url: str | None = Field(default=None, max_length=500, pattern=r"^https://")
    maps_url: str | None = Field(default=None, max_length=500, pattern=r"^https://")


@internal.post("/orders/{product}/{order_id}/progress")
def progress(product: str, order_id: int, body: ProgressIn, db: Session = Depends(get_db)):
    rec = studio.order_by_id(db, product, order_id)
    added = studio.progress(db, rec, **{**body.model_dump(), "key": f"media:{body.key}"})
    db.commit()
    return {"added": added}


@internal.put("/orders/{product}/{order_id}/final-video")
async def final_video(product: str, order_id: int, request: Request, sha256: str = Query(pattern="^[0-9a-f]{64}$"),
                      approved_by: str = Query(max_length=150), db: Session = Depends(get_db)):
    limit = get_settings().max_upload_mb * 1024 * 1024
    with tempfile.TemporaryFile() as tmp:  # on disk: the server has little memory
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, "The video is too large")
            tmp.write(chunk)
        tmp.seek(0)

        def save():
            out = studio.receive_video(db, studio.order_by_id(db, product, order_id), tmp, sha256=sha256, approved_by=approved_by)
            db.commit()
            return out
        d = await run_in_threadpool(save)
    return {"status": d["status"], "media_id": d["current_media_id"]}


class DeliveryIn(BaseModel):
    at: datetime
    day: date  # the same moment in the office's time zone
    ref: str = Field(min_length=1, max_length=150)
    sender: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=40)


@internal.post("/orders/{product}/{order_id}/delivery")
def delivery(product: str, order_id: int, body: DeliveryIn, db: Session = Depends(get_db)):
    out = studio.delivery_message(db, studio.order_by_id(db, product, order_id), at=body.at, ref=body.ref, sender=body.sender,
                                  phone=body.phone, zone_date=body.day)
    db.commit()
    return out


@internal.get("/ai")
def ai(db: Session = Depends(get_db)):
    return studio.ai_access(db)


class UsageIn(BaseModel):
    operation: str = Field(max_length=40)
    model: str = Field(max_length=80)
    cost_usd: float = Field(ge=0, le=100)
    units: dict = {}
    ref: str = Field(default="", max_length=200)


@internal.post("/ai/usage")
def ai_usage(body: UsageIn, db: Session = Depends(get_db)):
    studio.ai_used(db, **body.model_dump())
    db.commit()
    return {}
