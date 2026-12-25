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
  * سقيا out of place (Hayah, 24 Dec 2026: #1319 stood at 149, between 137 and #1640): the Shopify sync had made a
    second record of an old order. An old order's سقيا numbered after the old ones goes back to its free place; a
    second copy goes last. The سقيا from #1640 on then follow the old ones without a jump.
  * One سقيا for several units (Hayah, 25 Dec 2026: "#1640 all of them 138, do not mention #1641"): see ONE_SUQYA.
Nothing else is deleted, except a duplicate سقيا a manager ticks. Safe to run again: when all is in place, nothing changes.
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
# {order: the orders whose سقيا units together are one سقيا, shown under the first}. #1640 and #1641 are one customer,
# three minutes apart; the workbook has them as one row, 138 (4000 boxes). The other items of #1641 are not touched.
ONE_SUQYA = {"1640": ("1640", "1641")}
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


def _units(db: Session, cfg: dict) -> dict[str, int]:
    """{order number: how many سقيا the order has on Shopify} for orders that are not cancelled."""
    out: dict[str, int] = {}
    for o in db.scalars(select(ShopifyOrder).where(ShopifyOrder.cancelled.is_(False), ShopifyOrder.raw.is_not(None))):
        lines = [li for li in o.raw.get("lines") or []
                 if shopify.is_suqya({"title": li.get("title") or "", "variant_title": li.get("variant_title")}, cfg)]
        if lines and (key := rn.order_key(o.name)):
            out[key] = sum(int(li.get("quantity") or 1) for li in lines)
    return out


def suqya_plan(db: Session, cfg: dict, *, shopify_order: bool = False) -> dict:
    """Where every سقيا belongs, without changing anything.
      stray: an order before #1640 whose سقيا is numbered after the last one of those orders
      copies: [(second record, the one it repeats)]: more records than the order has on Shopify, with the same
              boxes and price as one that stays
      moves: [(record, new number)]. shopify_order: from #1640 on, sort by Shopify number; otherwise the
             order they are in now is kept."""
    recs = sorted(align._records(db, "suqya"), key=lambda s: s.suqya_no)
    keys = align.order_keys(db, "suqya", recs)
    merged, units = {s.id for s in _merged_suqya(db)}, _units(db, cfg)
    own = [s for s in recs if s.id not in merged and keys[s.id]]
    old = [s for s in own if int(keys[s.id]) < FROM_ORDER]
    last = max((int(keys[s.id]) for s in old), default=0)
    base = min((s.suqya_no for s in old if int(keys[s.id]) == last),  # the last old one; without any, the start of the rest
               default=min((s.suqya_no for s in recs if keys[s.id]), default=1) - 1)
    kept: dict[str, list[Suqya]] = {}
    copies = []
    for s in own:
        mine = kept.setdefault(keys[s.id], [])
        same = next((k for k in mine if (k.quantity, k.sale_price) == (s.quantity, s.sale_price)), None)
        late = int(keys[s.id]) >= FROM_ORDER or s.suqya_no > base
        if late and same is not None and keys[s.id] in units and len(mine) >= units[keys[s.id]]:
            copies.append((s, same))
        else:
            mine.append(s)
    second = {s.id for s, _ in copies}
    target: dict[int, int] = {}
    used = {s.suqya_no for s in recs}
    stray = [s for s in old if s.suqya_no > base and s.id not in second]
    for s in sorted(stray, key=lambda s: (int(keys[s.id]), s.suqya_no)):  # back between its neighbours, if a number is free
        k = int(keys[s.id])
        settled = [(int(keys[x.id]), target.get(x.id, x.suqya_no)) for x in old
                   if x.id not in second and (x.suqya_no <= base or x.id in target)]
        below = [n for key, n in settled if key <= k]
        above = [n for key, n in settled if key > k]
        free = next((n for n in range(max(below) + 1, min(above)) if n not in used), None) if below and above else None
        if free:
            target[s.id] = free
            used.add(free)
    late = [s for s in own if int(keys[s.id]) >= FROM_ORDER and s.id not in second]
    if shopify_order:
        item = dict(db.execute(select(ShopifyOrderItem.suqya_id, ShopifyOrderItem.id).where(ShopifyOrderItem.suqya_id.is_not(None))).all())
        late.sort(key=lambda s: (int(keys[s.id]), item.get(s.id, 0), s.suqya_no))
    line = late + sorted([s for s in recs if s.id in merged or s.id in second], key=lambda s: s.suqya_no)
    fixed = {target.get(s.id, s.suqya_no) for s in recs if s not in line}
    n = base
    for s in line:
        n += 1
        while n in fixed:
            n += 1
        target[s.id] = n
    return {"stray": [s for s in stray if s.id in target], "copies": copies,
            "moves": [(s, target[s.id]) for s in recs if s.id in target]}


def _together(db: Session) -> list[tuple[str, list[Suqya], list[ShopifyOrderItem]]]:
    """[(order, its سقيا records, its Shopify items)] for every ONE_SUQYA group that is not one record yet."""
    recs = align._records(db, "suqya")
    keys = align.order_keys(db, "suqya", recs)
    out = []
    for main, orders in ONE_SUQYA.items():
        mine = sorted((s for s in recs if keys[s.id] in orders), key=lambda s: s.suqya_no)
        items = [i for i, o in db.execute(select(ShopifyOrderItem, ShopifyOrder).join(ShopifyOrder, ShopifyOrder.id == ShopifyOrderItem.order_id)
                                          .where(ShopifyOrderItem.kind == "suqya", ShopifyOrder.cancelled.is_(False)).order_by(ShopifyOrderItem.id))
                 if rn.order_key(o.name) in orders]
        if len(mine) > 1 or (mine and (rn.order_numbers(mine[0].shopify_order) != [main] or any(i.suqya_id != mine[0].id for i in items))):
            out.append((main, mine, items))
    return out


def _join(db: Session, actor: User | None) -> tuple[list[dict], dict[int, int]]:
    """Make each group one سقيا: boxes and price of all units, cost and dates from whichever row has them. The record
    with a sent or saved plaque stays, else the first. The others are deleted; the audit log keeps every row.
    Returns (report rows, {deleted record id: the one that stays})."""
    from app.services.audit import snapshot
    rep, into = [], {}
    for main, mine, items in _together(db):
        keep = min(mine, key=lambda s: (s.sent_at is None, s.plaque_saved_at is None, len(rn.order_numbers(s.shopify_order)) > 1, s.suqya_no))
        rest = [s for s in mine if s is not keep]
        before = snapshot(keep)
        if items:
            ids = [i.suqya_id for i in items]
            boxes = [db.get(Suqya, i.suqya_id).quantity if i.suqya_id and ids.count(i.suqya_id) == 1 else shopify.suqya_svc.boxes_in(i.title)
                     for i in items]
            keep.quantity, keep.sale_price = sum(boxes), sum(i.amount or 0 for i in items)
        whole = next((s for s in mine if len(rn.order_numbers(s.shopify_order)) > 1), None)
        for f in ("cost", "received_date", "delivery_date"):
            v = getattr(whole, f, None) or getattr(keep, f) or next((getattr(s, f) for s in rest if getattr(s, f)), None)
            setattr(keep, f, v)
        keep.shopify_order, keep.updated_at = f"#{main}", utcnow()
        for i in items:
            i.suqya_id = keep.id
        db.flush()
        audit(db, "suqya.joined", "suqya", keep.suqya_no, actor=actor, before={"kept": before, "joined": [snapshot(s) for s in rest]},
              after=snapshot(keep))
        for s in rest:
            into[s.id] = keep.id
            db.delete(s)
        db.flush()
        rep.append({"id": keep.id, "order": f"#{main}", "count": len(mine), "quantity": keep.quantity, "price": float(keep.sale_price or 0),
                    "plaques_lost": sum(1 for s in rest if s.plaque_saved_at or s.sent_at)})
    return rep, into


def suqya_to_fix(db: Session) -> int:
    """How many سقيا stand in the wrong place, twice, or apart when they belong together."""
    p = suqya_plan(db, shopify.config(db))
    return len(p["stray"]) + len(p["copies"]) + sum(len(mine) for _, mine, _ in _together(db))


def _relink(db: Session, copies: list[tuple]) -> None:
    """The Shopify item points to the record that stays, so deleting the copy never makes the sync create it again."""
    for s, keep in copies:
        if db.scalar(select(ShopifyOrderItem.id).where(ShopifyOrderItem.suqya_id == keep.id).limit(1)) is None:
            for i in db.scalars(select(ShopifyOrderItem).where(ShopifyOrderItem.suqya_id == s.id)):
                i.suqya_id = keep.id
    db.flush()


def _delete_copies(db: Session, ids: set[int], copies: list[tuple], actor: User | None) -> list[dict]:
    """Delete the duplicates a manager ticked. One with a saved or sent plaque is always kept. What the copy knows
    and the record that stays does not (cost, dates) moves over; the audit log keeps the whole row."""
    from app.services.audit import snapshot
    keep = {s.id: k for s, k in copies}
    out = []
    for s in [s for s, _ in copies] + _merged_suqya(db):
        if s.id not in ids or s.plaque_saved_at or s.sent_at:
            continue
        if db.scalar(select(ShopifyOrderItem.id).where(ShopifyOrderItem.suqya_id == s.id).limit(1)) is not None:
            continue  # still the only record of a Shopify item
        if k := keep.get(s.id):
            for f in ("cost", "received_date", "delivery_date"):
                if getattr(k, f) is None:
                    setattr(k, f, getattr(s, f))
        audit(db, "suqya.delete", "suqya", s.suqya_no, actor=actor, before=snapshot(s), after={"why": "duplicate"})
        out.append({"kind": "suqya", "number": s.suqya_no, "order": s.shopify_order})
        db.delete(s)
    db.flush()
    return out


def _targets(db: Session, kind: str, first: int) -> list[tuple]:
    """[(record, new number)] for every well or sacrifice of an order from `first` on."""
    _, num, fk = align.KINDS[kind]
    recs = align._records(db, kind)
    keys = align.order_keys(db, kind, recs)
    item = dict(db.execute(select(fk, ShopifyOrderItem.id).where(fk.is_not(None))).all())
    late = [r for r in recs if keys[r.id] and int(keys[r.id]) >= first]
    fixed = {getattr(r, num) for r in recs if r not in late}
    n = max((getattr(r, num) for r in recs if keys[r.id] and int(keys[r.id]) < first), default=min(getattr(r, num) for r in late) - 1)
    out = []
    for r in sorted(late, key=lambda r: (int(keys[r.id]), item.get(r.id, 0), getattr(r, num))):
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


def restore(db: Session, *, actor: User | None, delete_ids: set[int] | None = None, suqya_only: bool = False) -> dict:
    """delete_ids: duplicate سقيا the manager ticked. suqya_only: leave wells and sacrifices as they are. Do it in the caller's transaction.
    The caller commits (apply) or rolls back (preview)."""
    db.execute(text("select pg_advisory_xact_lock(:k)"), {"k": shopify.LOCK_ID})  # no Shopify order comes in meanwhile
    items = [x for x in missing_items(db) if not suqya_only or x[0].kind == "suqya"]
    rep = {"restored": [], "moved": [], "failed": [], "duplicates": [], "deleted": [], "joined": [], "plaque_images_old_number": []}
    cfg, copies, wells = shopify.config(db), _copies(db), {}
    if not items and not suqya_to_fix(db) and not _merged_suqya(db):
        return rep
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
    rep["joined"], into = _join(db, actor)
    back = first.pop("suqya", None) is not None or bool(rep["joined"]) or suqya_only
    twice = suqya_plan(db, cfg)["copies"]
    _relink(db, twice)
    rep["deleted"] = _delete_copies(db, delete_ids or set(), twice, actor)

    plan = suqya_plan(db, cfg, shopify_order=back)
    todo = [(kind, _targets(db, kind, start)) for kind, start in first.items()] + [("suqya", plan["moves"])]
    for kind, targets in todo:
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
    for j in rep["joined"]:
        j["number"] = db.get(Suqya, j.pop("id")).suqya_no
    for kind, rid, name, title in done:
        model, num, _ = align.KINDS[kind]
        if kind == "suqya" and rid in into:
            continue
        r = db.get(model, rid)
        rep["restored"].append({"kind": kind, "number": getattr(r, num), "order": name, "title": title,
                                "name": getattr(r, "customer_name", None) or getattr(r, "donor_name", None)})
    rep["duplicates"] = [{"kind": "suqya", "id": s.id, "number": s.suqya_no, "order": s.shopify_order, "same_as": same and same.suqya_no,
                          "locked": bool(s.plaque_saved_at or s.sent_at)}
                         for s, same in plan["copies"] + [(m, None) for m in _merged_suqya(db)]]
    rep["restored"].sort(key=lambda x: (list(align.KINDS).index(x["kind"]), x["number"]))
    audit(db, "workbook.restored", "workbook", None, actor=actor, after=rep)
    psvc.queue_sheet_sync(db)
    return rep


# Hayah's list of 25 Dec 2026; the orders after #1709 follow in Shopify order. Hayah, the same day: "the change must be
# on the سقيا projects section directly", so the Shopify sync applies it by itself, once.
LIST = {"1581": [137], "1640": [138], "1674": [139, 140, 141], "1675": [142], "1709": [143]}
LIST_STATE = "suqya_list_2026_12_25"


def _as_listed(db: Session) -> bool:
    """Exactly the listed numbers, #1641 gone, and the later orders in Shopify order."""
    recs = sorted(align._records(db, "suqya"), key=lambda s: s.suqya_no)
    keys = align.order_keys(db, "suqya", recs)
    got: dict[str, list[int]] = {}
    for s in recs:
        if keys[s.id]:
            got.setdefault(keys[s.id], []).append(s.suqya_no)
    twice = {s.id for s, _ in suqya_plan(db, shopify.config(db))["copies"]}
    later = [int(keys[s.id]) for s in recs if keys[s.id] and int(keys[s.id]) > 1709 and s.id not in twice]
    return "1641" not in got and all(got.get(k) == v for k, v in LIST.items()) and later == sorted(later)


def apply_list(db: Session) -> str | None:
    """Put سقيا on the listed numbers, once. Only when the result is exactly the list: otherwise nothing changes and the
    card on the سقيا page stays for a manager. A backup is written first. Copies are never deleted here."""
    from app.services import backup
    from app.services.settings_store import get_setting, set_setting
    if get_setting(db, LIST_STATE).get("done"):
        return None
    if not db.scalar(select(ShopifyOrder.id).where(ShopifyOrder.name == "#1640")):
        return None
    restore(db, actor=None, suqya_only=True)  # try it first
    fits = _as_listed(db)
    db.rollback()
    if not fits:
        if get_setting(db, LIST_STATE).get("result") != "does not fit":
            set_setting(db, LIST_STATE, {"done": False, "result": "does not fit"})
            db.commit()
        return "does not fit"
    files = backup.make_backup("before-suqya-list")["files"]
    restore(db, actor=None, suqya_only=True)
    if not _as_listed(db):  # something came in between: the next sync tries again
        db.rollback()
        return "does not fit"
    set_setting(db, LIST_STATE, {"done": True, "result": "applied", "at": utcnow().isoformat(), "backup": files})
    db.commit()
    return "applied"
