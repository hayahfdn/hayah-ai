"""Cancelled orders keep their number (Hayah, 1 Jan 2027)

Wells already have the construction status "cancelled"; sacrifices and سقيا get the same mark. A Shopify item
remembers that its cancellation was handled, so a manager who takes the mark off is never overruled by a sync.

Revision ID: 0022
Revises: 0021
Create Date: 2027-01-01 21:30:00
"""
from alembic import op
import sqlalchemy as sa

revision = '0022'
down_revision = '0021'
branch_labels = None
depends_on = None


def upgrade():
    for table in ("sacrifices", "suqya"):
        op.add_column(table, sa.Column("cancelled", sa.Boolean, nullable=False, server_default="false"))
    op.add_column("shopify_order_items", sa.Column("cancelled_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("shopify_order_items", "cancelled_at")
    for table in ("suqya", "sacrifices"):
        op.drop_column(table, "cancelled")
