"""Returning customers (Hayah, 20 Dec 2026).

A customer who already ordered before (a well, a sacrifice or a سقيا with the same phone number) gets the
source «Repeated/<how they came this time>», e.g. «Repeated/Insta Ads», «Repeated/Instagram» or
«Repeated/Website» when they came straight to the site. Items of one Shopify order are one order: buying a
well and a sheep together does not make the sheep "repeated".
"""
from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Project, Sacrifice, Suqya

PREFIX = "Repeated/"


def _shop_no(v: str | None) -> int | None:
    d = re.sub(r"\D", "", v or "")
    return int(d) if d else None


def is_repeat(db: Session, rec) -> bool:
    """True when the same phone has an order that came before this one."""
    phone = getattr(rec, "customer_phone_e164", None)
    if not phone:
        return False
    mine_shop, mine_day = _shop_no(rec.shopify_order), rec.order_date
    for model in (Project, Sacrifice, Suqya):
        q = select(model.id, model.order_date, model.shopify_order).where(model.customer_phone_e164 == phone)
        if model is Project:
            q = q.where(Project.merged_into_id.is_(None))  # a merged duplicate is not an order of its own
        if isinstance(rec, model):
            q = q.where(model.id != rec.id)
        for _, day, shop in db.execute(q).all():
            other_shop = _shop_no(shop)
            if mine_shop and other_shop:
                if other_shop < mine_shop:
                    return True
                continue  # the same order, or a later one
            if day and mine_day and day < mine_day:
                return True
    return False


def label(source: str | None) -> str:
    """'Insta Ads' -> 'Repeated/Insta Ads'; no source (straight to the site) -> 'Repeated/Website'."""
    s = (source or "").strip()
    if s.lower().startswith("repeated"):
        return s if "/" in s else PREFIX + "Website"
    return PREFIX + (s or "Website")


def mark_shopify(db: Session, rec) -> None:
    """A new Shopify order from a returning customer: its stored source becomes 'Shopify (Repeated/…)'."""
    db.flush()
    if not is_repeat(db, rec):
        return
    raw = rec.sales_source or "Shopify"
    m = re.fullmatch(r"Shopify \((.*)\)", raw)
    inner = m.group(1) if m else ("" if raw == "Shopify" else raw)
    if inner.lower().startswith("repeated"):
        return
    rec.sales_source = f"Shopify ({PREFIX}{inner or 'Website'})"[:120]
