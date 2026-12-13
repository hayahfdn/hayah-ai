"""سقيا rows from the Excel workbook (Su Nov, Su Dec ...): received and delivery dates, cost

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-13 03:00:00

Hayah, 13 Dec 2026: the system's orders (wells, sacrifices, سقيا) follow the workbook. The سقيا sheets have
received / delivery dates and a cost; the cost is for the managers' finance only and never shown to staff.
"""
from alembic import op
import sqlalchemy as sa

revision = '0019'
down_revision = '0018'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("suqya", sa.Column("received_date", sa.Date))
    op.add_column("suqya", sa.Column("delivery_date", sa.Date))
    op.add_column("suqya", sa.Column("cost", sa.Numeric(12, 2)))


def downgrade():
    op.drop_column("suqya", "cost")
    op.drop_column("suqya", "delivery_date")
    op.drop_column("suqya", "received_date")
