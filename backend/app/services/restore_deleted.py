"""Bring back the Shopify orders a workbook upload deleted (Hayah, 24 Dec 2026).

The sheet uploaded on 24 Dec had two order numbers in one cell, which the upload then read as one huge number, so
it deleted every well, sacrifice and سقيا of the Shopify orders newer than the sheet. New orders that arrived after
the upload took the numbers of the deleted ones.

  * What is missing: a unit of a Shopify order from #1640 on (Hayah, 18 Dec: from #1640 the system follows
    Shopify) that no longer has its well, sacrifice or سقيا. Cancelled and refunded orders are left out.
  * Wells and sacrifices come back with the values they had when they were deleted (the audit log holds a full
    copy); without a copy, and for سقيا, they are made again from the Shopify order.
  * Numbers: from the first missing order on, records are numbered in the order of their Shopify numbers, right
    after the last record before it. Orders that took a deleted order's number move to their own place.
    Records without a Shopify number keep theirs. سقيا are put back in this order too: the Shopify sync had
    already made the deleted ones again, under new numbers.
Nothing is deleted. Safe to run again: when nothing is missing, nothing changes.
"""
from __future__ import annotations

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import AuditLog, Contractor, Project, Sacrifice, ShopifyOrder, ShopifyOrderItem, Suqya, User, utcnow
from app.services import finance as fin, projects as psvc, renumber as rn, shopify, suqya as qsvc, workbook_align as align
from app.services.audit import audit

FROM_ORDER = 1640
KINDS = {"well": "wells", "sacrifice": "sacrifices", "suqya": "suqya"}
LINK = {"well": "project_id", "sacrifice": "sacrifice_id", "suqya": "suqya_id"}
WHY = "restored after an upload deleted Shopify orders"
PHONE = ("customer_phone_e164", "customer_phone_country", "customer_phone_status")
NOT_COPIED = {"id", "well_id", "sacrifice_no", "version", "is_sample", "merged_into_id", "updated_at", "parent_project_id"}


def missing_items(db: Session) -> list[tuple[ShopifyOrderItem, ShopifyOrder]]:
    rows = db.execute(select(ShopifyOrderItem, ShopifyOrder).join(ShopifyOrder, ShopifyOrder.id == ShopifyOrderItem.order_id)
                      .where(ShopifyOrder.cancelled.is_(False), ShopifyOrder.source != "history",
                             ShopifyOrderItem.kind.in_(KINDS))).all()
    out = [(i, o) for i, o in rows if getattr(i, LINK[i.kind]) is None and int(rn.order_key(o.name) or 0) >= FROM_ORDER
           and (o.financial_status or "") not in {"refunded", "voided"}]
    return sorted(out, key=lambda x: (int(rn.order_key(x[1].name)), x[0].id))


def _copies(db: Session) -> dict[tuple[str, str], list[dict]]:
    """{(kind, order number): the rows as they were when an upload last deleted that order}."""
    out: dict[tuple[str, str], list[dict]] = {}
    for a in db.scalars(select(AuditLog).where(AuditLog.action == "workbook.replace_deleted").order_by(AuditLog.id.desc())):
        found: dict[tuple[str, str], list[dict]] = {}
        for kind, num in (("well", "well_id"), ("sacrifice", "sacrifice_no")):
            for r in sorted((a.before or {}).get(KINDS[kind]) or [], key=lambda r: r[num]):
                if key := rn.order_key(r.get("shopify_order")):
                    found.setdefault((kind, key), []).append(r)
        for k, v in found.items():
            out.setdefault(k, v)
    return out


def _take(copies: list[dict], amount, field: str) -> dict | None:
    """The copy that fits this item: the one with its price, else the first one left."""
    if not copies:
        return None
    same = [c for c in copies if amount is not None and c.get(field) is not None and float(c[field]) == float(amount)]
    c = (same or copies)[0]
    copies.remove(c)
    return c


def _from_copy(db: Session, kind: str, copy: dict, wells: dict[int, int], cfg: dict):
    from app.services.undo import _restore_types
    model = Project if kind == "well" else Sacrifice
    cols = {c.key for c in model.__mapper__.column_attrs}
    data = {k: v for k, v in _restore_types(model, copy).items() if k in cols - NOT_COPIED and v is not None}
    if data.get("contractor_id") and db.get(Contractor, data["contractor_id"]) is None:
        data.pop("contractor_id")
    phone = {k: data.pop(k) for k in PHONE if k in data}
    if kind == "well":
        rec = psvc.create_project(db, {**data, "well_id": shopify._next_well_id(db, cfg)}, actor=None, source="shopify")
        wells[copy["id"]] = rec.id
    else:
        parent = copy.get("parent_project_id")
        parent = wells.get(parent) or (parent if parent and db.get(Project, parent) else None)
        rec = fin.create_sacrifice(db, {**data, "sacrifice_no": shopify._next_sacrifice_no(db, cfg), "parent_project_id": parent},
                                   actor=None, source="shopify")
    for k, v in phone.items():
        setattr(rec, k, v)
    db.flush()
    return rec


def _from_shopify(db: Session, item: ShopifyOrderItem, order: ShopifyOrder, cfg: dict) -> bool:
    if not order.raw:
        return False
    o = shopify._from_raw_order(order.raw)
    units, _ = shopify._plan(db, order, o, cfg)
    linked = {(i.line_item_id, i.unit): i for i in db.scalars(select(ShopifyOrderItem).where(ShopifyOrderItem.order_id == order.id))}
    for x in units:  # an add-on made again finds the well it was bought with
        i = linked.get((x["line"]["id"], x["unit"]))
        if i is not None and i.project_id:
            x["created_project"] = db.get(Project, i.project_id)
    x = next((x for x in units if (x["line"]["id"], x["unit"], x["kind"]) == (item.line_item_id, item.unit, item.kind)), None)
    if x is None:
        return False
    shopify._create_unit(db, order, o, x, cfg, paid=True, item=item)
    return True


def _merged_suqya(db: Session) -> list[Suqya]:
    """سقيا rows the sheet made for two orders at once ("#1640, #1641"). The orders' own سقيا are separate records,
    so such a row is a duplicate. It is not deleted: it goes after the others and is listed."""
    return [s for s in db.scalars(select(Suqya).order_by(Suqya.suqya_no)) if len(rn.order_numbers(s.shopify_order)) > 1]


def _targets(db: Session, kind: str, first: int) -> list[tuple]:
    """[(record, new number)] for every record of an order from `first` on."""
    _, num, fk = align.KINDS[kind]
    recs = align._records(db, kind)
    keys = align.order_keys(db, kind, recs)
    item = dict(db.execute(select(fk, ShopifyOrderItem.id).where(fk.is_not(None))).all())
    merged = {s.id for s in _merged_suqya(db)} if kind == "suqya" else set()
    late = [r for r in recs if keys[r.id] and int(keys[r.id]) >= first]
    fixed = {getattr(r, num) for r in recs if r not in late}
    n = max((getattr(r, num) for r in recs if keys[r.id] and int(keys[r.id]) < first), default=min(getattr(r, num) for r in late) - 1)
    out = []
    for r in sorted(late, key=lambda r: (r.id in merged, int(keys[r.id]), item.get(r.id, 0), getattr(r, num))):
        n += 1
        while n in fixed:
            n += 1
        out.append((r, n))
    return out


def _move_suqya(db: Session, moves: list[tuple], actor: User | None) -> list[int]:
    moves = [(s, s.suqya_no, n) for s, n in moves if s.suqya_no != n]
    for s, _, n in moves:
        s.suqya_no = rn.TMP + n
    db.flush()
    for s, old, n in moves:
        s.suqya_no, s.updated_at = n, utcnow()
        if s.design and str(s.design.get("suqya_no") or "") == str(old):
            s.design = {**s.design, "suqya_no": str(n)}
    db.flush()
    rn._rewrite_audit(db, "suqya", {old: n for _, old, n in moves})
    for s, old, n in moves:
        audit(db, "suqya.renumber", "suqya", n, actor=actor, before={"suqya_no": old}, after={"suqya_no": n, "why": WHY})
    align.set_suqya_counter(db)
    return [n for s, _, n in moves if s.plaque_saved_at]


def restore(db: Session, *, actor: User | None) -> dict:
    """Do it in the caller's transaction. The caller commits (apply) or rolls back (preview)."""
    db.execute(text("select pg_advisory_xact_lock(:k)"), {"k": shopify.LOCK_ID})  # no Shopify order comes in meanwhile
    items = missing_items(db)
    rep = {"restored": [], "moved": [], "failed": [], "duplicates": [], "plaque_images_old_number": []}
    if not items:
        return rep
    cfg, copies, wells = shopify.config(db), _copies(db), {}
    first: dict[str, int] = {}
    old_no = {(k, r.id): getattr(r, align.KINDS[k][1]) for k in align.KINDS for r in align._records(db, k)}
    order = {"well": 0, "sacrifice": 1, "suqya": 2}  # wells first, so a sheep bought with one finds it
    done = []
    for item, o in sorted(items, key=lambda x: order[x[0].kind]):
        key = rn.order_key(o.name)
        copy = None if item.kind == "suqya" else _take(copies.get((item.kind, key)) or [], item.amount,
                                                       "sale_amount" if item.kind == "well" else "sale_price")
        if copy is not None:
            setattr(item, LINK[item.kind], _from_copy(db, item.kind, copy, wells, cfg).id)
            db.flush()
        elif not _from_shopify(db, item, o, cfg):
            rep["failed"].append({"kind": KINDS[item.kind], "order": o.name, "title": item.title})
            continue
        kind = KINDS[item.kind]
        first[kind] = min(first.get(kind, int(key)), int(key))
        done.append((kind, getattr(item, LINK[item.kind]), o.name, item.title))
    merged = _merged_suqya(db)
    if merged:
        first["suqya"] = min([int(n) for s in merged for n in rn.order_numbers(s.shopify_order)] + [first.get("suqya", 10**9)])

    for kind, start in first.items():
        targets = _targets(db, kind, start)
        if kind == "wells":
            images = rn.move_projects(db, targets, actor=actor, source="shopify", why=WHY)
        elif kind == "sacrifices":
            images = rn.apply_moves(db, [(r, n, rn.KEEP) for r, n in targets], actor=actor, reason=WHY)["plaque_image_old_number"]
        else:
            images = _move_suqya(db, targets, actor)
        rep["plaque_images_old_number"] += [{"kind": kind, "number": n} for n in images]
        for r, n in targets:
            old = old_no.get((kind, r.id))
            if old is not None and old != n:
                rep["moved"].append({"kind": kind, "from": old, "to": n, "order": r.shopify_order})
    for kind, rid, name, title in done:
        model, num, _ = align.KINDS[kind]
        r = db.get(model, rid)
        rep["restored"].append({"kind": kind, "number": getattr(r, num), "order": name, "title": title,
                                "name": getattr(r, "customer_name", None) or getattr(r, "donor_name", None)})
    rep["duplicates"] = [{"kind": "suqya", "number": s.suqya_no, "order": s.shopify_order} for s in merged]
    rep["restored"].sort(key=lambda x: (list(align.KINDS).index(x["kind"]), x["number"]))
    audit(db, "workbook.restored", "workbook", None, actor=actor, after=rep)
    psvc.queue_sheet_sync(db)
    return rep
