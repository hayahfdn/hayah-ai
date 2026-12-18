"""Make the system's order numbers follow the Excel workbook (Hayah, 13 Dec 2026).

Hayah: "update it on the system specially the orders (wells, sacrifices, suqya) as it show on the excel
sheet and future projects will be numbered accordingly".

Orders that arrived live from Shopify got the next free number in the system, while the team gave
them a number in the workbook; the two can differ (Shopify order #1339 is well 1438 in the sheet but
may be another number in the system). Before a workbook replace loads the new values, this step moves
every well, sacrifice and سقيا to the number the workbook gives it:

  * Matched by the Shopify order number (the workbook's "Shopify" column). An order with several items
    of the same kind (two سقيا on #1454) pairs them in number order. A record already on one of its
    order's workbook numbers stays where it is.
  * A record sitting on a workbook number that belongs to another order moves out of the way.
  * Records the workbook does not have (orders newer than the sheet) are numbered right after the
    sheet's highest number, in the order they came in, so new orders continue from the sheet.
  * Records below the sheet's highest number that the sheet does not have keep their number.
  * Nothing is deleted here. Plaques, certificates, videos, chats and Shopify links follow the record
    (they hang on its internal id); saved plaque images that still show the old number are listed.

Moves go through temporary numbers in one transaction, so swaps are fine.
"""
from __future__ import annotations

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.models import AuditLog, Counter, Project, Sacrifice, ShopifyOrder, ShopifyOrderItem, Suqya, User, utcnow
from app.services import renumber as rn
from app.services.audit import audit

KINDS = {
    "wells": (Project, "well_id", ShopifyOrderItem.project_id),
    "sacrifices": (Sacrifice, "sacrifice_no", ShopifyOrderItem.sacrifice_id),
    "suqya": (Suqya, "suqya_no", ShopifyOrderItem.suqya_id),
}
WHY = "workbook numbering"


def _records(db: Session, kind: str) -> list:
    model, num, _ = KINDS[kind]
    q = select(model)
    if hasattr(model, "is_sample"):
        q = q.where(model.is_sample.is_(False))
    return [r for r in db.scalars(q) if 0 < getattr(r, num) < rn.TMP]


def _keys(db: Session, kind: str, recs: list) -> dict[int, str | None]:
    """{record id: Shopify order number (digits)} from the record's own column or its Shopify item link."""
    _, _, fk = KINDS[kind]
    linked = dict(db.execute(select(fk, ShopifyOrder.name).join(ShopifyOrder, ShopifyOrder.id == ShopifyOrderItem.order_id)
                             .where(fk.is_not(None))).all())
    return {r.id: rn.order_key(r.shopify_order) or rn.order_key(linked.get(r.id)) for r in recs}


def order_keys(db: Session, kind: str, recs: list) -> dict[int, str | None]:
    """Public: {record id: Shopify order number (digits)} for wells / sacrifices / suqya."""
    return _keys(db, kind, recs)


def sheet_last_order(data: dict) -> int | None:
    """The highest Shopify order number written anywhere in the sheet (wells, sacrifices, سقيا).

    Hayah, 18 Dec 2026: "only take from the sheet orders till #1639, complete the rest from shopify from
    #1640". Orders up to this number follow the sheet; Shopify orders after it are not in the sheet yet and
    stay as they came from Shopify."""
    nums = [int(k) for kind in ("wells", "sacrifices", "suqya") for r in data.get(kind) or []
            if (k := rn.order_key(r.get("shopify_order")))]
    return max(nums) if nums else None


def plan(db: Session, data: dict, *, cutoff: int | None = None) -> dict:
    """{kind: {"moves": [(record, old, new, why)], "extra": [...], "next": n}} without changing anything.

    cutoff: the sheet's last Shopify order. Shopify orders after it are numbered first after the sheet, from the
    Shopify setting "First Well ID / sacrifice number to use" when that is higher (Hayah, 18 Dec 2026: "add the
    next well from shopify as number 1630 and continue from there")."""
    out = {}
    try:
        from app.services.shopify import config as shop_config
        cfg = shop_config(db)
    except Exception:  # noqa: BLE001 - no Shopify set up
        cfg = {}
    start = {"wells": cfg.get("well_id_start"), "sacrifices": cfg.get("sacrifice_no_start")}
    for kind, (model, num, _) in KINDS.items():
        rows = data.get(kind) or []
        excel = {r[num]: rn.order_key(r.get("shopify_order")) for r in rows if r.get(num)}
        recs = _records(db, kind)
        keys = _keys(db, kind, recs)
        at = {getattr(r, num): r for r in recs}
        target: dict[int, int] = {}  # record id -> workbook number
        taken: set[int] = set()

        # 1. the record already on a workbook number of its own order (or on a workbook number with no
        #    Shopify order in the system yet) stays there
        #    A workbook row with an empty Shopify cell keeps a Shopify record whose order is nowhere in the sheet.
        excel_keys = {k for k in excel.values() if k}
        for n, k in excel.items():
            r = at.get(n)
            if r is None:
                continue
            rk = keys[r.id]
            if rk == k or rk is None or (k is None and rk not in excel_keys):
                target[r.id] = n
                taken.add(n)
        # 2. records of an order pair with that order's remaining workbook numbers, in number order
        by_key: dict[str, list[int]] = {}
        for n, k in sorted(excel.items()):
            if k and n not in taken:
                by_key.setdefault(k, []).append(n)
        waiting: dict[str, list] = {}
        for r in sorted(recs, key=lambda r: getattr(r, num)):
            if r.id not in target and keys[r.id]:
                waiting.setdefault(keys[r.id], []).append(r)
        extra = []
        for k, rs in waiting.items():
            free = by_key.get(k, [])
            for r, n in zip(rs, free):
                target[r.id] = n
                taken.add(n)
            if k in by_key and len(rs) > len(free):
                extra += [{"number": getattr(r, num), "order": f"#{k}"} for r in rs[len(free):]]
        # 3. everything else: keep its number unless a workbook row owns it, or it is above the sheet
        top = max(excel) if excel else 0
        rest = [r for r in recs if r.id not in target]
        movers = [r for r in rest if getattr(r, num) in excel or getattr(r, num) > top]
        keep = {getattr(r, num) for r in rest if r not in movers}
        nxt = max([top, *keep, 0]) + 1
        try:
            nxt = max(nxt, int(start.get(kind) or 0))
        except (TypeError, ValueError):
            pass

        def newer(r) -> bool:
            return bool(cutoff and keys[r.id] and int(keys[r.id]) > cutoff)
        # Shopify orders after the sheet come first, in order number order; then newer records keep their order
        # (and their number when they already follow the sheet); records pushed off a workbook number come last
        for r in sorted(movers, key=lambda r: (not newer(r), int(keys[r.id] or 0) if newer(r) else 0,
                                               getattr(r, num) <= top, getattr(r, num))):
            target[r.id] = nxt
            nxt += 1
        moves = []
        for r in recs:
            n = target.get(r.id, getattr(r, num))
            if n != getattr(r, num):
                k = keys[r.id]
                why = (f"Shopify order #{k} is {n} in the workbook" if n in excel and excel[n] == k and k
                       else "same as the workbook" if n in excel
                       else "not in the workbook yet: numbered after the sheet")
                moves.append((r, getattr(r, num), n, why))
        out[kind] = {"moves": sorted(moves, key=lambda m: m[1]), "extra": extra, "top": top, "next": nxt}
    return out


def summary(p: dict) -> dict:
    """The plan as plain data for the preview."""
    return {kind: {"moves": [{"from": o, "to": n, "why": w,
                              "name": getattr(r, "customer_name", None) or getattr(r, "donor_name", None),
                              "order": r.shopify_order} for r, o, n, w in v["moves"]],
                   "extra": v["extra"], "sheet_top": v["top"], "next_number": v["next"]}
            for kind, v in p.items()}


def apply(db: Session, p: dict, *, actor: User | None) -> dict:
    """Do the moves. Returns the numbers whose saved plaque image shows the old number."""
    images = {"wells": [], "sacrifices": [], "suqya": []}
    w = [(r, n) for r, _, n, _ in p["wells"]["moves"]]
    if w:
        images["wells"] = rn.move_projects(db, w, actor=actor, source="workbook", why=WHY)
    s = [(r, n, rn.KEEP) for r, _, n, _ in p["sacrifices"]["moves"]]
    if s:
        res = rn.apply_moves(db, s, actor=actor, reason=WHY)
        images["sacrifices"] = res["plaque_image_old_number"]
    q = p["suqya"]["moves"]
    if q:
        for r, _, n, _ in q:
            r.suqya_no = rn.TMP + n
        db.flush()
        for r, old, n, why in q:
            r.suqya_no = n
            r.updated_at = utcnow()
            if r.design and str(r.design.get("suqya_no") or "") == str(old):
                r.design = {**r.design, "suqya_no": str(n)}
            if r.plaque_saved_at:
                images["suqya"].append(n)
        db.flush()
        moves = {old: n for _, old, n, _ in q}
        for old, n in moves.items():
            db.execute(update(AuditLog).where(AuditLog.entity_type == "suqya", AuditLog.entity_id == str(old))
                       .values(entity_id=f"~{n}"))
        db.execute(update(AuditLog).where(AuditLog.entity_type == "suqya", AuditLog.entity_id.like("~%"))
                   .values(entity_id=func.substr(AuditLog.entity_id, 2)))
        for r, old, n, why in q:
            audit(db, "suqya.renumber", "suqya", n, actor=actor, before={"suqya_no": old}, after={"suqya_no": n, "why": why})
    db.flush()
    return images


def set_suqya_counter(db: Session) -> None:
    """The next سقيا number is one more than the highest one (the counter may have run ahead of the sheet)."""
    top = db.scalar(select(func.max(Suqya.suqya_no))) or 0
    c = db.get(Counter, "suqya")
    if c is None:
        db.add(Counter(name="suqya", value=top))
    else:
        c.value = top
    db.flush()
