"""Create chat messages and external user mappings."""

from alembic import op
import sqlalchemy as sa

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "messages",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("conversation_id", sa.String(length=120), nullable=False),
        sa.Column("sender_id", sa.String(length=120), nullable=False),
        sa.Column("client_message_id", sa.String(length=120), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "sender_id",
            "client_message_id",
            name="uq_message_sender_client_id",
        ),
    )
    op.create_index("ix_messages_conversation_id", "messages", ["conversation_id"])
    op.create_table(
        "external_user_mappings",
        sa.Column("host_user_id", sa.String(length=120), nullable=False),
        sa.Column("provider_user_id", sa.String(length=120), nullable=False),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("host_user_id"),
        sa.UniqueConstraint("provider_user_id"),
    )


def downgrade() -> None:
    op.drop_table("external_user_mappings")
    op.drop_index("ix_messages_conversation_id", table_name="messages")
    op.drop_table("messages")
