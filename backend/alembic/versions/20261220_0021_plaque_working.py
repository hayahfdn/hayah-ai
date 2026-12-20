"""The plaque as last changed, kept on the server (Hayah, 20 Dec 2026)

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-20 05:20:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = '0021'
down_revision = '0020'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "plaque_working",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("record_id", sa.Integer, nullable=False, index=True),
        sa.Column("design", JSONB, nullable=False, server_default="{}"),
        sa.Column("updated_by", sa.String(200)),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("kind", "record_id", name="uq_plaque_working_order"),
    )


def downgrade():
    op.drop_table("plaque_working")
