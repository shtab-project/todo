"""Directions of tasks; a task without one is general, so stored tasks stay as is."""

import sqlalchemy as sa
from alembic import op

revision = "todo_0004"
down_revision = "todo_0003"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "todo_directions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workspace_key",
            sa.String(64),
            sa.ForeignKey("todo_workspaces.key", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(40), nullable=False),
        sa.Column("color", sa.String(7), nullable=False),
        sa.UniqueConstraint("workspace_key", "name", name="uq_todo_directions_name"),
    )


def downgrade():
    op.drop_table("todo_directions")
