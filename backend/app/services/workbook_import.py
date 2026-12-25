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


# Shopify does not know these: the workbook fills them in on a سقيا that came from Shopify.
SUQYA_SHEET_ONLY = ("cost", "received_date", "delivery_date")


def sync_suqya(db: Session, rows: list[dict], *, actor: User, update_existing: bool) -> dict:
    """سقيا follow Shopify, not the workbook (Hayah, 24 Dec 2026). Nothing is deleted or renumbered.
      * A row of a Shopify order the system already has never changes its number, name, quantity or price; with
        update_existing it only fills in what Shopify does not know (cost and dates), pairing the order's rows
        with its سقيا in number order. When the counts differ, or one cell names several orders, the row is
        skipped and listed.
      * A row the system does not have at all is added under its own number, when that number is free.
      * A row without a Shopify number (cash, bank transfer) takes the workbook's values with update_existing
        (an empty cell never wipes a value; notes typed in the system are kept)."""
    from app.models import Suqya
    from app.services import suqya as qsvc, workbook_align as align
    from app.services.renumber import order_numbers
    from app.services.restore_deleted import ONE_SUQYA

    rep = {"added": [], "updated": [], "skipped": []}
    recs = list(db.scalars(select(Suqya).order_by(Suqya.suqya_no)))
    keys = align.order_keys(db, "suqya", recs)
    have = {s.suqya_no: s for s in recs}
    by_order: dict[str, list] = {}
    for s in recs:
        if keys[s.id]:
            by_order.setdefault(keys[s.id], []).append(s)

    def skip(r, why):
        rep["skipped"].append({"number": r["suqya_no"], "order": r.get("shopify_order"), "why": [why]})

    def add(r):
        if r["suqya_no"] in have:
            return skip(r, "number already used by another order")
        vals = {k: r.get(k) for k in SUQYA_FIELDS if r.get(k) is not None}
        s = qsvc.create(db, {**vals, "notes": "\n".join(_suqya_lines(r))}, no=r["suqya_no"], actor=actor)
        have[s.suqya_no] = s
        rep["added"].append(s.suqya_no)

    sheet_orders: dict[str, list[dict]] = {}
    for r in rows:
        nums = order_numbers(r.get("shopify_order"))
        if nums and nums[0] in ONE_SUQYA and set(nums) <= set(ONE_SUQYA[nums[0]]):
            nums = nums[:1]  # "#1640, #1641" is one سقيا in the system too
        if len(nums) > 1:
            skip(r, "several orders in one cell")
        elif nums:
            sheet_orders.setdefault(nums[0], []).append(r)
        elif (s := have.get(r["suqya_no"])) is None:
            add(r)
        elif keys.get(s.id):
            skip(r, "number already used by another order")
        elif update_existing and _update_suqya(db, s, r, actor):
            rep["updated"].append(s.suqya_no)
    for key, rs in sheet_orders.items():
        mine = by_order.get(key)
        if not mine:
            for r in rs:
                add(r)
        elif not update_existing:
            continue
        elif len(mine) != len(rs):
            for r in rs:
                skip(r, "different count in Shopify")
        else:
            for s, r in zip(mine, sorted(rs, key=lambda r: r["suqya_no"])):
                if _update_suqya(db, s, r, actor, only=SUQYA_SHEET_ONLY):
                    rep["updated"].append(s.suqya_no)
    return rep


def _suqya_lines(r: dict) -> list[str]:
    return list(r.get("notes") or []) + [f"{SUQYA_MARK}{r['sheet']} sheet, row {r['row']})."]


def _update_suqya(db: Session, s, r: dict, actor: User, *, only: tuple | None = None) -> bool:
    """Write a workbook row's values on a سقيا (only: just these columns, notes untouched). True when it changed."""
    from app.services import phones, prayers, suqya as qsvc
    from app.services.audit import audit

    vals = {k: r.get(k) for k in only or SUQYA_FIELDS if r.get(k) is not None}
    before = {**qsvc.view(s), **{k: str(getattr(s, k) or "") for k in SUQYA_SHEET_ONLY}}
    changed = False
    for k, v in vals.items():
        if k == "donor_name":
            name, phrase = prayers.split_dua(v)
            if (name or None) != s.donor_name or (phrase and phrase != s.dua):
                s.donor_name = name or None
                if phrase:
                    s.dua = phrase
                changed = True
        elif getattr(s, k) != v:
            setattr(s, k, v)
            changed = True
    if not only:
        lines, old_lines = _suqya_lines(r), set((s.notes or "").splitlines())
        hand = [ln for ln in (s.notes or "").splitlines()
                if ln.strip() and not ln.startswith(SUQYA_MARK) and ln not in lines and not _was_workbook_line(ln, old_lines)]
        notes = "\n".join(lines + hand)
        if notes != (s.notes or ""):
            s.notes = notes
            changed = True
        if "customer_phone" in vals:
            phones.apply(s)
    if changed:
        s.updated_at = utcnow()
        db.flush()
        audit(db, "suqya.update", "suqya", s.suqya_no, actor=actor, actor_label="workbook replace", before=before,
              after={**qsvc.view(s), **{k: str(getattr(s, k) or "") for k in SUQYA_SHEET_ONLY}})
    return changed


def _was_workbook_line(line: str, old: set[str]) -> bool:
    """Lines an earlier import wrote (payment / add-ons / its own notes) are replaced, not kept as hand notes."""
    return line.startswith(("Payment: ", "Add-ons: ", "No order date in the ", "order date: ", "received date: ",
                            "delivery date: "))
