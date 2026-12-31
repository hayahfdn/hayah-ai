"""Sacrifice plaques (well plaques live under /api/projects/{well_id}/plaques)."""
import json
import shutil
import tempfile

from fastapi import APIRouter, Depends, File, Form, UploadFile
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import ALL_ROLES, MANAGERS, PROJECT_CREATORS, require_roles
from app.models import User
from app.services import plaques as svc

router = APIRouter(prefix="/api/plaques", tags=["plaques"])
EDITORS = Depends(require_roles(PROJECT_CREATORS))


@router.get("/sacrifices/{no}")
def sacrifice_data(no: int, db: Session = Depends(get_db), _: User = EDITORS):
    return {"sacrifice": svc.sacrifice_plaque_data(db, no), "saved": svc.list_sacrifice_plaques(db, no)}


@router.post("/sacrifices/{no}", status_code=201)
def save_sacrifice(no: int, file: UploadFile = File(...), design: str = Form(...), approve: bool = Form(False),
                   db: Session = Depends(get_db), user: User = EDITORS):
    parsed = svc.parse_design(design)
    with tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024) as tmp:
        shutil.copyfileobj(file.file, tmp)
        row = svc.save_sacrifice_plaque(db, no, tmp, mime_type=file.content_type, design=parsed, actor=user, approve=approve)
    db.commit()
    return row


# ---------------- plaque workflow (wells and sacrifices) ----------------
from datetime import date  # noqa: E402

from fastapi import HTTPException, Query, Response  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.models import Plaque, PlaqueStatus, PlaqueVersion, Project, Sacrifice  # noqa: E402
from app.services import plaque_flow as flow  # noqa: E402

GROUPS = {
    "confirm": flow.OPEN,
    "approved": [PlaqueStatus.approved_for_contractor],
    "sent": [PlaqueStatus.sent_to_contractor],
}


def _plaque(db: Session, pid: int, lock: bool = False) -> Plaque:
    q = select(Plaque).where(Plaque.id == pid)
    pl = db.scalar(q.with_for_update() if lock else q)
    if not pl:
        raise HTTPException(404, "No such plaque")
    return pl


@router.get("")
def list_all(group: str = Query("confirm", pattern="^(confirm|approved|sent)$"), kind: str | None = None,
             q: str | None = None, db: Session = Depends(get_db), user: User = EDITORS):
    if group == "approved" and user.role not in MANAGERS:
        # approved and waiting for the contractor = the manager's step; employees are not shown it (Hayah, 2026-11-19)
        raise HTTPException(403, "Approved plaques waiting for the contractor are handled by a manager")
    return flow.list_plaques(db, GROUPS[group], kind=kind, q=q)


@router.get("/counts")
def counts(db: Session = Depends(get_db), user: User = EDITORS):
    return flow.counts(db, for_manager=user.role in MANAGERS)


@router.get("/order/{kind}/{number}")
def for_order(kind: str, number: int, db: Session = Depends(get_db), _: User = EDITORS):
    """The plaque of one order (None if it has none yet)."""
    rec = _order(db, kind, number)
    pl = flow.get_plaque(db, rec)
    return flow.row(db, pl, rec, versions=True) if pl else None


# ---------------- the plaque as last changed (Hayah, 20 Dec 2026) ----------------
class WorkingIn(BaseModel):
    design: dict


def _working(db: Session, kind: str, number: int):
    from app.models import PlaqueWorking
    rec = _order(db, kind, number)
    return rec, db.scalar(select(PlaqueWorking).where(PlaqueWorking.kind == kind, PlaqueWorking.record_id == rec.id))


@router.get("/working/{kind}/{number}")
def get_working(kind: str, number: int, db: Session = Depends(get_db), _: User = Depends(require_roles(ALL_ROLES))):
    """The plaque exactly as it was last changed (null when it was never changed after its last save)."""
    _, w = _working(db, kind, number)
    return {"design": w.design, "at": w.updated_at.isoformat(), "by": w.updated_by} if w else None


@router.put("/working/{kind}/{number}")
def put_working(kind: str, number: int, body: WorkingIn, db: Session = Depends(get_db), user: User = EDITORS):
    from app.models import PlaqueWorking, utcnow
    if len(json.dumps(body.design)) > 3_000_000:
        raise HTTPException(413, "The plaque design is too large")
    rec, w = _working(db, kind, number)
    if not w:
        w = PlaqueWorking(kind=kind, record_id=rec.id)
        db.add(w)
    w.design, w.updated_by, w.updated_at = body.design, user.full_name, utcnow()
    db.commit()
    return {"at": w.updated_at.isoformat()}


@router.delete("/working/{kind}/{number}", status_code=204)
def drop_working(kind: str, number: int, db: Session = Depends(get_db), _: User = EDITORS):
    _, w = _working(db, kind, number)
    if w:
        db.delete(w)
        db.commit()
    return Response(status_code=204)


@router.post("/order/{kind}/{number}", status_code=201)
def create_for_order(kind: str, number: int, db: Session = Depends(get_db), user: User = EDITORS):
    """Start the plaque of an existing order by hand (older orders have no automatic draft)."""
    rec = _order(db, kind, number)
    pl = flow.create_draft(db, rec, actor=user, source="dashboard")
    db.commit()
    return flow.row(db, pl, rec, versions=True)


def _order(db: Session, kind: str, number: int):
    if kind == "well":
        rec = db.scalar(select(Project).where(Project.well_id == number))
    elif kind == "sacrifice":
        rec = db.scalar(select(Sacrifice).where(Sacrifice.sacrifice_no == number))
    else:
        raise HTTPException(404, "Unknown order type")
    if not rec:
        raise HTTPException(404, f"No {kind} number {number}")
    return rec


@router.get("/{pid}")
def one(pid: int, db: Session = Depends(get_db), _: User = EDITORS):
    return flow.row(db, _plaque(db, pid), versions=True)


class StatusIn(BaseModel):
    to: PlaqueStatus
    note: str | None = Field(default=None, max_length=1000)


@router.post("/{pid}/status")
def change_status(pid: int, body: StatusIn, db: Session = Depends(get_db), user: User = EDITORS):
    pl = _plaque(db, pid, lock=True)
    flow.set_status(db, pl, body.to, user, body.note)
    db.commit()
    return flow.row(db, pl)


class SendIn(BaseModel):
    contractor_id: int
    country: str | None = Field(default=None, max_length=80)
    sent_on: date | None = None
    note: str | None = Field(default=None, max_length=1000)


@router.post("/{pid}/send-to-contractor")
def send(pid: int, body: SendIn, db: Session = Depends(get_db), user: User = Depends(require_roles(MANAGERS))):
    pl = _plaque(db, pid, lock=True)
    flow.send_to_contractor(db, pl, contractor_id=body.contractor_id, country=body.country, on=body.sent_on,
                            actor=user, note=body.note)
    db.commit()
    return flow.row(db, pl)


@router.get("/{pid}/file")
def file(pid: int, version_id: int | None = None, download: bool = False, db: Session = Depends(get_db), _: User = EDITORS):
    pl = _plaque(db, pid)
    vid = version_id or pl.approved_version_id or pl.current_version_id
    v = db.get(PlaqueVersion, vid) if vid else None
    if not v or v.plaque_id != pl.id:
        raise HTTPException(404, "No such plaque version")
    data, mime, name = flow.version_file(db, v)
    rec = flow.record_of(db, pl)
    nice = f"{'plaque' if pl.kind == 'well' else 'sacrifice-plaque'}-{flow.number(rec)}-v{v.version}.png"
    return Response(content=data, media_type=mime, headers={
        "Content-Disposition": f'{"attachment" if download else "inline"}; filename="{nice}"',
        "Cache-Control": "private, max-age=3600"})


class ZipIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)


@router.post("/zip")
def zip_many(body: ZipIn, db: Session = Depends(get_db), _: User = EDITORS):
    data = flow.zip_files(db, body.ids)
    return Response(content=data, media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="plaques-{date.today().isoformat()}.zip"'})



# ---------------------------------------------------------------- to the customer on WhatsApp
from app.services import plaque_whatsapp as pwa  # noqa: E402


@router.post("/{pid}/whatsapp-opened")
def whatsapp_opened(pid: int, db: Session = Depends(get_db), user: User = EDITORS):
    """The employee tapped the WhatsApp icon (WhatsApp opens on their device): log it."""
    pl = _plaque(db, pid, lock=True)
    out = pwa.opened(db, pl, user)
    db.commit()
    return out


# ---------------- approved image library for plaques (Hayah, 20 Nov 2026) ----------------
# The built-in solar well picture lives in the app (frontend/public/plaque-images). Images people upload
# are kept in the database (app settings, so the nightly backup has them), shrunk in the browser first.
# Images are never deleted from the library, so a saved plaque that uses one always opens again.
import re  # noqa: E402
import uuid as _uuid  # noqa: E402

from app.services.audit import audit  # noqa: E402
from app.services.settings_store import get_setting, set_setting  # noqa: E402

images = APIRouter(prefix="/api/plaque-images", tags=["plaques"])
BUILTIN_IMAGES = [{"id": "solar-well", "name": "البئر الشمسي · Solar well", "src": "/plaque-images/solar-well.png", "builtin": True}]
_DATA_URL = re.compile(r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$")
MAX_IMAGE_BYTES = 3_000_000


class ImageIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    data_url: str = Field(max_length=MAX_IMAGE_BYTES)


@images.get("")
def list_images(db: Session = Depends(get_db), _: User = EDITORS):
    return BUILTIN_IMAGES + [{**i, "builtin": False} for i in get_setting(db, "plaque_images").get("items", [])]


@images.post("", status_code=201)
def add_image(body: ImageIn, db: Session = Depends(get_db), user: User = EDITORS):
    if not _DATA_URL.match(body.data_url):
        raise HTTPException(415, "Upload a PNG, JPEG or WebP image")
    lib = get_setting(db, "plaque_images")
    item = {"id": _uuid.uuid4().hex[:12], "name": body.name.strip(), "src": body.data_url, "by": user.full_name}
    lib["items"] = [*lib.get("items", []), item]
    set_setting(db, "plaque_images", lib, user.id)
    audit(db, "plaque_image.add", "settings", item["id"], actor=user, after={"name": item["name"], "bytes": len(body.data_url)})
    db.commit()
    return {**item, "builtin": False}


# ---------------- the order's details for WhatsApp (Hayah, 19 Dec 2026) ----------------
@router.get("/summary/{kind}/{number}")
def order_summary(kind: str, number: int, db: Session = Depends(get_db), _: User = EDITORS):
    """What the «إرسال التفاصيل» icon puts in one WhatsApp message, in Hayah's order: project number, main order,
    add-ons, country, selling price, sales source, Shopify order number and the customer's phone with its
    country code. Selling price only: cost and profit never leave here, so Employees can use it."""
    from app.models import Contractor, Suqya
    from app.services import addons, repeat_customers, well_types
    from app.services.sales_sources import send_source

    def _src(rec, shown):
        """Hayah (20 Dec 2026): a returning customer shows «Repeated/…», or just «Repeated» with no other source."""
        if shown and shown.startswith("Repeated"):
            return shown
        return repeat_customers.label(shown) if repeat_customers.is_repeat(db, rec) else shown

    def money(v):
        return str(v) if v is not None else None

    def phone(v):
        """+44XXXXXXXXXX in E.164 -> spaced international form, e.g. "+44 7700 900123" (Hayah, 19 Dec 2026); anything unreadable stays as typed."""
        import phonenumbers
        try:
            return phonenumbers.format_number(phonenumbers.parse(v, None), phonenumbers.PhoneNumberFormat.INTERNATIONAL) if v else v
        except Exception:
            return v

    if kind == "suqya":
        s = db.scalar(select(Suqya).where(Suqya.suqya_no == number))
        if not s:
            raise HTTPException(404, f"No suqya number {number}")
        return {"kind": kind, "number": s.suqya_no, "main": f"{s.quantity} عبوة" if s.quantity else None,  # quantity only (Hayah)
                "extras": None, "country": None,  # always Mecca, so no location (Hayah, 31 Dec 2026)
                "sale_price": money(s.sale_price),
                "currency": s.currency or "USD", "sales_source": _src(s, send_source(s.sales_source)), "shopify_order": s.shopify_order,
                "phone": phone(s.customer_phone_e164) or s.customer_phone}
    rec = _order(db, kind, number)
    con = db.get(Contractor, rec.contractor_id) if rec.contractor_id else None
    extras = addons.shorten(rec.extras)
    if isinstance(rec, Project):
        main = well_types.short_label(rec.well_type)  # the short type, e.g. «يدوي» (Hayah's example)
        extras = addons.without_sheep(extras)  # the sheep is its own sacrifice, with its own details (Hayah, 21 Dec 2026)
        price, country = rec.sale_amount, (con.country if con and con.country else rec.country)
    else:
        main = (rec.animal_type or "").strip() or None  # the animal only, e.g. «خروف» (Hayah)
        price, country = rec.sale_price, (con.country if con else None)
    return {"kind": kind, "number": number, "main": main, "extras": extras, "country": country,
            "sale_price": money(price), "currency": rec.currency or "USD", "sales_source": _src(rec, send_source(rec.sales_source, rec.source_group)),
            "shopify_order": rec.shopify_order, "phone": phone(rec.customer_phone_e164) or rec.customer_phone}
