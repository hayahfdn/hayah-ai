"""Add-ons as one word (سيراميك، إطعام …), without the product title or the project's name

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-20 05:00:00

Hayah, 20 Dec 2026. Only items that name a known add-on are shortened; anything else stays. The Shopify
product titles stay on shopify_order_items. A well is left alone if shortening would show more sheep than
it has linked sacrifices, so no sheep sacrifice is ever created because of this change.
"""
from alembic import op
import sqlalchemy as sa

revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade():
    from app.services.addons import shorten, sheep_count
    conn = op.get_bind()
    linked = dict(conn.execute(sa.text(
        "SELECT parent_project_id, count(*) FROM sacrifices WHERE parent_project_id IS NOT NULL GROUP BY parent_project_id")).all())
    for table, has_sheep in (("projects", True), ("sacrifices", False)):
        rows = conn.execute(sa.text(f"SELECT id, extras FROM {table} WHERE extras IS NOT NULL")).all()
        for rid, extras in rows:
            new = shorten(extras)
            if new == extras:
                continue
            if has_sheep and sheep_count(new) > max(sheep_count(extras), linked.get(rid, 0)):
                continue
            conn.execute(sa.text(f"UPDATE {table} SET extras = :e WHERE id = :i"), {"e": new, "i": rid})


def downgrade():
    pass
