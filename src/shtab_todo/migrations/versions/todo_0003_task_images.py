"""Store task images separately from workspace snapshots."""

import sqlalchemy as sa
from alembic import op

revision = "todo_0003"
down_revision = "todo_0002"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "todo_task_images",
        sa.Column(
            "workspace_key",
            sa.String(64),
            sa.ForeignKey("todo_workspaces.key", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("task_id", sa.Uuid(), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("media_type", sa.String(32), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
    )


def downgrade():
    op.drop_table("todo_task_images")
