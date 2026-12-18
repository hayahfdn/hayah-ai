"""Profit is for Ghazi and Hayah only: users.can_see_profit

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-18 06:00:00

Hayah, 18 Dec 2026: "make sure profit only visible to ghazi and hayah". Until now every manager saw the
profit columns and the Financial Summary. A per-person switch now decides it. It starts on for:
- the first super admin account (made by the installer: Hayah's own login), and
- any manager account whose name or email says Ghazi (Ghazi / غازي).
Everyone else starts without it. A person who sees profit can switch it on or off for others in
Settings > Users.
"""
from alembic import op
import sqlalchemy as sa

revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("can_see_profit", sa.Boolean, nullable=False, server_default=sa.false()))
    op.execute(
        "UPDATE users SET can_see_profit = true "
        "WHERE role IN ('super_admin', 'operations_manager') AND ("
        " id = (SELECT min(id) FROM users WHERE role = 'super_admin')"
        " OR lower(full_name) LIKE '%ghazi%' OR lower(email) LIKE '%ghazi%' OR full_name LIKE '%غازي%')")


def downgrade():
    op.drop_column("users", "can_see_profit")
