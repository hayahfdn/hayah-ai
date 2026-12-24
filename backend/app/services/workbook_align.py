"""Make the system's order numbers follow the Excel workbook (Hayah, 13 Dec 2026).

Hayah: "update it on the system specially the orders (wells, sacrifices, suqya) as it show on the excel
sheet and future projects will be numbered accordingly".

Orders that arrived live from Shopify got the next free number in the system, while the team gave
them a number in the workbook; the two can differ (Shopify order #1339 is well 1438 in the sheet but
may be another number in the system). Before a workbook replace loads the new values, this step moves
every well and sacrifice to the number the workbook gives it. سقيا numbers never move: they follow Shopify
(Hayah, 24 Dec 2026). The upload applies moves only when they were approved (app/api/imports.py):

  * Matched by the Shopify order number (the workbook's "Shopify" column). An order with several items
    of the same kind (two sheep on #1454) pairs them in number order. A record already on one of its
    order's workbook numbers stays where it is.
  * A record sitting on a workbook number that belongs to another order moves out of the way.
    It goes after the highest number in use.
  * Every other record the workbook does not have keeps its number.
  * Nothing is deleted here. Plaques, certificates, videos, chats and Shopify links follow the record
    (they hang on its internal id); saved plaque images that still show the old number are listed.

Moves go through temporary numbers in one transaction, so swaps are fine.
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Counter, Project, Sacrifice, ShopifyOrder, ShopifyOrderItem, Suqya, User
from app.services import renumber as rn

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
    nums = [int(k) for kind in KINDS for r in data.get(kind) or [] for k in rn.order_numbers(r.get("shopify_order"))]
    return max(nums) if nums else None


def plan(db: Session, data: dict) -> dict:
    """{kind: {"moves": [(record, old, new, why)], "extra": [...], "next": n}} without changing anything."""
    out = {}
    for kind, (model, num, _) in KINDS.items():
        if kind == "suqya":
            top = max((s.suqya_no for s in _records(db, kind)), default=0)
            out[kind] = {"moves": [], "extra": [], "top": top, "next": top + 1}
            continue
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
        # 3. everything else keeps its number, unless a workbook row owns that number
        top = max(excel) if excel else 0
        rest = [r for r in recs if r.id not in target]
        nxt = max([top, *at]) + 1
        for r in sorted((r for r in rest if getattr(r, num) in excel), key=lambda r: getattr(r, num)):
            target[r.id] = nxt
            nxt += 1
        moves = []
        for r in recs:
            n = target.get(r.id, getattr(r, num))
            if n != getattr(r, num):
                k = keys[r.id]
                why = (f"Shopify order #{k} is {n} in the workbook" if n in excel and excel[n] == k and k
                       else "same as the workbook" if n in excel
                       else "the workbook gives this number to another order: moved after the last number")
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
    images = {"wells": [], "sacrifices": []}
    w = [(r, n) for r, _, n, _ in p["wells"]["moves"]]
    if w:
        images["wells"] = rn.move_projects(db, w, actor=actor, source="workbook", why=WHY)
    s = [(r, n, rn.KEEP) for r, _, n, _ in p["sacrifices"]["moves"]]
    if s:
        res = rn.apply_moves(db, s, actor=actor, reason=WHY)
        images["sacrifices"] = res["plaque_image_old_number"]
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
