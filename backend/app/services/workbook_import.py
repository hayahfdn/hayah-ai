"""Load month-sheet wells extracted from Hayah's workbook into the system.

Input is the JSON written by scripts/workbook_pdf_extract.py (the same shape can
later come from an .xlsx reader). Rules:
  * A row without a clear Well ID is never imported; it is reported.
  * A Well ID that already exists is never overwritten; it is reported.
  * A delivery date from the workbook is recorded as a delivery confirmation,
    approved by the person running the import, so the audit trail says where
    it came from.
  * Nothing is deleted.
"""
from __future__ import annotations

import re
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ConstructionStatus, Contractor, PaymentStatus, User, utcnow
from app.services import delivery as dsvc, projects as psvc
from app.services.finance import ensure_workbook_defaults

SOURCE = "workbook_import"
_PREFIX = {"pak": ("PAK", "Pak", "Pakistan"), "nep": ("NEP", "Nepal", "Nepal"),
           "bang": ("BANG", "Bangladesh", "Bangladesh"), "india": ("IND", "India", "India"), "ind": ("IND", "India", "India"),
           "tiz": ("TZ", "Tanzania", "Tanzania"), "tz": ("TZ", "Tanzania", "Tanzania"),
           "sa": ("SA", "Saudi water", "Saudi Arabia")}


def contractor_for(db: Session, text: str | None, created: list[str]) -> Contractor | None:
    if not text:
        return None
    m = re.fullmatch(r"\s*([A-Za-z]+)\s*(\d+)\s*", text)
    if not m or m.group(1).lower() not in _PREFIX:
        return None
    code_p, name_p, country = _PREFIX[m.group(1).lower()]
    code = f"{code_p}{int(m.group(2))}"
    c = db.scalar(select(Contractor).where(Contractor.code == code))
    if not c:
        c = Contractor(code=code, name=f"{name_p} {int(m.group(2))}", country=country)
        db.add(c)
        db.flush()
        created.append(code)
    return c


def _money(v) -> Decimal | None:
    return None if v is None else Decimal(str(v)).quantize(Decimal("0.01"))


def import_wells(db: Session, data: dict, *, actor: User) -> dict:
    ensure_workbook_defaults(db)
    report = {"imported": 0, "delivered": 0, "skipped_existing": [], "skipped_no_id": [],
              "unknown_contractor": [], "contractors_created": [], "by_month": {}}
    for sheet in data["sheets"]:
        month = sheet["month"]
        stats = report["by_month"].setdefault(month, {"wells": 0, "sales": Decimal("0"), "cost": Decimal("0")})
        for r in sheet["rows"]:
            wid = r.get("well_id")
            if not wid:
                report["skipped_no_id"].append({"month": month, "pages": r.get("pages")})
                continue
            if psvc.get_by_well_id(db, wid):
                report["skipped_existing"].append(wid)
                continue
            con = contractor_for(db, r.get("contractor"), report["contractors_created"])
            if r.get("contractor") and not con:
                report["unknown_contractor"].append({"well_id": wid, "contractor": r["contractor"]})
            source = r.get("sales_source")
            notes_in = r.get("notes")
            if month == "2026-08" and notes_in and not source:
                # In the August sheet the lead source was typed in the notes column.
                source, notes_in = notes_in, None
            notes = [n for n in (notes_in, f"Follow-up: {r['follow_up']}" if r.get("follow_up") and r["follow_up"] != ".." else None) if n]
            notes.append(f"Imported from the workbook ({month} sheet, PDF page {r['pages'][0]}).")
            sale, cost = _money(r.get("sale_amount")), _money(r.get("cost"))
            fields = {
                "well_id": wid, "order_date": _d(r.get("order_date")), "customer_name": r.get("customer_name"),
                "well_type": r.get("well_type"), "contractor_id": con.id if con else None,
                "country": con.country if con else None, "sale_amount": sale, "cost": cost,
                "payment_method": r.get("payment_method"), "extras": r.get("extras"), "sales_source": source,
                "received_date": _d(r.get("received_date")), "notes": "\n".join(notes),
                "payment_status": PaymentStatus.paid if sale and sale > 0 else PaymentStatus.unpaid,
            }
            delivered = _d(r.get("delivery_date"))
            if delivered:
                fields["construction_status"] = ConstructionStatus.completed
                fields["completion_date"] = delivered  # the sheet has no separate completion date
            p = psvc.create_project(db, {k: v for k, v in fields.items() if v is not None}, actor=actor, source=SOURCE)
            if delivered:
                dc = dsvc.create_pending(db, p, delivery_date=delivered, source=SOURCE, requested_by=actor,
                                         notes=f"Delivery date written in the workbook ({month} sheet)")
                dsvc.decide(db, dc, approve=True, actor=actor, note="Historical delivery from the workbook import")
                report["delivered"] += 1
            report["imported"] += 1
            stats["wells"] += 1
            stats["sales"] += sale or 0
            stats["cost"] += cost or 0
    for s in report["by_month"].values():
        s["sales"], s["cost"] = str(s["sales"]), str(s["cost"])
    return report


def _d(v) -> date | None:
    return date.fromisoformat(v) if v else None


# ---------------------------------------------------------------------------
# Full workbook (.xlsx): wells, sacrifices and money rows from app.services.workbook_xlsx
# ---------------------------------------------------------------------------
def import_full_workbook(db: Session, data: dict, *, actor: User) -> dict:
    from app.models import FinanceAccount, Sacrifice
    from app.services import finance as fin

    ensure_workbook_defaults(db)
    created: list[str] = []
    rep = {"wells": 0, "delivered": 0, "sacrifices": 0, "transactions": 0, "skipped_existing_wells": [],
           "skipped_existing_sacrifices": [], "contractors_created": created,
           # exactly what this import added, so it can be removed again in one click
           "created": {"wells": [], "sacrifices": [], "transactions": []}}
    con_cache: dict[str, Contractor] = {}

    def con(code):
        if not code:
            return None
        if code not in con_cache:
            m = re.fullmatch(r"([A-Z]+)(\d+)", code)
            con_cache[code] = contractor_for(db, f"{m.group(1).lower()} {m.group(2)}", created) if m else None
        return con_cache[code]

    for w in data["wells"]:
        wid = w.get("well_id")
        if not wid:
            continue
        if psvc.get_by_well_id(db, wid):
            rep["skipped_existing_wells"].append(wid)
            continue
        c = con(w.get("contractor"))
        sale, cost = w.get("sale_amount"), w.get("cost")
        notes = list(w.get("notes") or []) + [f"Imported from the workbook ({w['sheet']} sheet, row {w['row']})."]
        fields = {
            "well_id": wid, "order_date": w.get("order_date"), "customer_name": w.get("customer_name"),
            "well_type": w.get("well_type"), "contractor_id": c.id if c else None, "country": c.country if c else None,
            "sale_amount": sale, "cost": cost, "payment_method": w.get("payment_method"), "extras": w.get("extras"),
            "sales_source": w.get("sales_source"), "received_date": w.get("received_date"), "notes": "\n".join(notes),
            "shopify_order": w.get("shopify_order"),
            "payment_status": PaymentStatus.paid if sale and sale > 0 else PaymentStatus.unpaid,
        }
        delivered = w.get("delivery_date")
        if delivered:
            fields["construction_status"] = ConstructionStatus.completed
            fields["completion_date"] = delivered
        p = psvc.create_project(db, {k: v for k, v in fields.items() if v is not None}, actor=actor, source=SOURCE)
        if delivered:
            dc = dsvc.create_pending(db, p, delivery_date=delivered, source=SOURCE, requested_by=actor,
                                     notes=f"Delivery date written in the workbook ({w['sheet']} sheet)")
            dsvc.decide(db, dc, approve=True, actor=actor, note="Historical delivery from the workbook import")
            rep["delivered"] += 1
        rep["wells"] += 1
        rep["created"]["wells"].append(wid)

    for s in data["sacrifices"]:
        if db.scalar(select(Sacrifice).where(Sacrifice.sacrifice_no == s["sacrifice_no"])):
            rep["skipped_existing_sacrifices"].append(s["sacrifice_no"])
            continue
        c = con(s.get("contractor"))
        notes = list(s.get("notes") or []) + [f"Imported from the workbook ({s['sheet']} sheet, row {s['row']})."]
        fields = {k: s.get(k) for k in ("sacrifice_no", "order_date", "donor_name", "received_date", "delivery_date",
                                         "animal_type", "cost", "sale_price", "payment_method", "extras",
                                         "sales_source", "intention", "shopify_order", "customer_phone")}
        fields |= {"contractor_id": c.id if c else None, "notes": "\n".join(notes)}
        fin.create_sacrifice(db, {k: v for k, v in fields.items() if v is not None}, actor=actor, source=SOURCE)
        rep["sacrifices"] += 1
        rep["created"]["sacrifices"].append(s["sacrifice_no"])

    rep["suqya"] = sync_suqya(db, data.get("suqya") or [], actor=actor, update_existing=False)

    for lc in data.get("ledger_costs") or []:
        con(lc["contractor"])  # every contractor with a ledger sheet exists, even before its first payment (SA 1, Bang 2)

    accounts = {a.code: a for a in db.scalars(select(FinanceAccount))}
    for t in sorted(data["transactions"], key=lambda t: (t["date"], t.get("reference") or "")):
        c = con(t.get("contractor"))
        row = {"date": t["date"], "kind": t["kind"], "direction": t["direction"],
               "account_id": accounts[t["account"]].id if t.get("account") else None,
               "contractor_id": c.id if c else None, "channel": t.get("channel"), "category": t.get("category"),
               "amount": t["amount"], "description": (t.get("description") or "")[:500] or None,
               "reference": (t.get("reference") or "")[:120] or None}
        tx = fin.create_transaction(db, {k: v for k, v in row.items() if v is not None}, actor=actor, source=SOURCE)
        rep["transactions"] += 1
        rep["created"]["transactions"].append(tx.id)
    return rep


# ---------------------------------------------------------------------------
# سقيا rows (Su Nov, Su Dec ...), Hayah 13 Dec 2026
# ---------------------------------------------------------------------------
SUQYA_MARK = "Imported from the workbook ("
SUQYA_FIELDS = ("order_date", "donor_name", "quantity", "sale_price", "cost", "received_date", "delivery_date",
                "sales_source", "shopify_order", "customer_phone")


def sync_suqya(db: Session, rows: list[dict], *, actor: User, update_existing: bool, delete_missing: bool = False,
               sheet_only: bool = False, keep_after: int | None = None) -> dict:
    """Create the سقيا the system does not have yet. With update_existing, a سقيا with the same number takes the
    workbook's values (an empty cell never wipes a value; notes typed in the system are kept). With delete_missing,
    a سقيا that an earlier import created, that is no longer in the workbook and has no plaque or Shopify link,
    is deleted (anything with work on it is kept and listed). With sheet_only (18 Dec 2026), any سقيا not in the
    workbook is deleted, also ones from Shopify or typed in, unless it has a plaque or was sent to the customer.
    keep_after: a سقيا whose Shopify order number is above it is newer than the sheet and is kept."""
    from app.models import ShopifyOrderItem, Suqya
    from app.services import phones, prayers, suqya as qsvc
    from app.services.audit import audit

    rep = {"added": [], "updated": [], "deleted": [], "kept": []}
    have = {s.suqya_no: s for s in db.scalars(select(Suqya))}
    for r in rows:
        lines = list(r.get("notes") or []) + [f"{SUQYA_MARK}{r['sheet']} sheet, row {r['row']})."]
        vals = {k: r.get(k) for k in SUQYA_FIELDS if r.get(k) is not None}
        s = have.get(r["suqya_no"])
        if s is None:
            s = qsvc.create(db, {**vals, "notes": "\n".join(lines)}, no=r["suqya_no"], actor=actor)
            rep["added"].append(s.suqya_no)
            continue
        if not update_existing:
            continue
        before = qsvc.view(s)
        old_lines = set((s.notes or "").splitlines())
        hand = [ln for ln in (s.notes or "").splitlines()
                if ln.strip() and not ln.startswith(SUQYA_MARK) and ln not in lines and not _was_workbook_line(ln, old_lines)]
        changed = False
        for k, v in vals.items():
            if k == "donor_name":
                name, phrase = prayers.split_dua(v)
                if (name or None) != s.donor_name or (phrase and phrase != s.dua):
                    s.donor_name = name or None
                    if phrase:
                        s.dua = phrase
                    changed = True
                continue
            if getattr(s, k) != v:
                setattr(s, k, v)
                changed = True
        notes = "\n".join(lines + hand)
        if notes != (s.notes or ""):
            s.notes = notes
            changed = True
        if "customer_phone" in vals:
            phones.apply(s)
        if changed:
            s.updated_at = utcnow()
            db.flush()
            audit(db, "suqya.update", "suqya", s.suqya_no, actor=actor, actor_label="workbook replace",
                  before=before, after=qsvc.view(s))
            rep["updated"].append(s.suqya_no)
    if delete_missing:
        nos = {r["suqya_no"] for r in rows}
        linked = set(db.scalars(select(ShopifyOrderItem.suqya_id).where(ShopifyOrderItem.suqya_id.is_not(None))))
        for no, s in sorted(have.items()):
            if no in nos or (not sheet_only and SUQYA_MARK not in (s.notes or "")):
                continue
            why = [w for w, on in (("plaque", s.design or s.plaque_saved_at), ("sent to the customer", s.sent_at),
                                   ("Shopify order", s.id in linked and not sheet_only)) if on]
            if keep_after:
                from app.services import workbook_align as align
                k = align.order_keys(db, "suqya", [s]).get(s.id)
                if k and int(k) > keep_after:
                    rep.setdefault("from_shopify", []).append(
                        {"number": no, "why": [f"Shopify order #{k}, after the sheet's last order #{keep_after}"]})
                    continue
            if why:
                rep["kept"].append({"number": no, "why": why})
                continue
            audit(db, "suqya.delete", "suqya", no, actor=actor, actor_label="workbook replace", before=qsvc.view(s))
            if s.id in linked:  # the Shopify order stays; only its link to this سقيا goes
                for it in db.scalars(select(ShopifyOrderItem).where(ShopifyOrderItem.suqya_id == s.id)):
                    it.suqya_id = None
                db.flush()
            db.delete(s)
            rep["deleted"].append(no)
        db.flush()
    return rep


def _was_workbook_line(line: str, old: set[str]) -> bool:
    """Lines an earlier import wrote (payment / add-ons / its own notes) are replaced, not kept as hand notes."""
    return line.startswith(("Payment: ", "Add-ons: ", "No order date in the ", "order date: ", "received date: ",
                            "delivery date: "))
