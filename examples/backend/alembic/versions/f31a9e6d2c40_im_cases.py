"""Replace the unrelated course demo with IM and user-sync case models.

Revision ID: f31a9e6d2c40
Revises: e07522a595f5
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f31a9e6d2c40"
down_revision: Union[str, Sequence[str], None] = "e07522a595f5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Remove the old Course/Lesson teaching schema and the unrelated `kj` field.
    op.drop_index("ix_lessons_course_id", table_name="lessons")
    op.drop_table("lessons")
    op.drop_table("courses")
    with op.batch_alter_table("messages") as batch_op:
        batch_op.drop_column("kj")
    with op.batch_alter_table("external_user_mappings") as batch_op:
        batch_op.drop_column("kj")

    op.create_table(
        "conversations",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("type", sa.String(length=16), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=True),
        sa.Column("created_by", sa.String(length=120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "conversation_members",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("conversation_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=120), nullable=False),
        sa.Column("role", sa.String(length=24), nullable=False),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_read_message_id", sa.String(length=36), nullable=True),
        sa.ForeignKeyConstraint(
            ["conversation_id"], ["conversations.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "conversation_id", "user_id", name="uq_conversation_member_user"
        ),
    )
    op.create_index(
        "ix_conversation_members_user_id", "conversation_members", ["user_id"]
    )
    op.create_table(
        "user_sync_jobs",
        sa.Column("job_id", sa.String(length=36), nullable=False),
        sa.Column("host_user_id", sa.String(length=120), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("job_id"),
    )
    op.create_index(
        "ix_user_sync_jobs_host_user_id", "user_sync_jobs", ["host_user_id"]
    )
    op.create_index(
        "ix_user_sync_jobs_status_updated",
        "user_sync_jobs",
        ["status", "updated_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_user_sync_jobs_status_updated", table_name="user_sync_jobs")
    op.drop_index("ix_user_sync_jobs_host_user_id", table_name="user_sync_jobs")
    op.drop_table("user_sync_jobs")
    op.drop_index(
        "ix_conversation_members_user_id", table_name="conversation_members"
    )
    op.drop_table("conversation_members")
    op.drop_table("conversations")

    with op.batch_alter_table("external_user_mappings") as batch_op:
        batch_op.add_column(
            sa.Column("kj", sa.String(length=36), server_default="kj", nullable=False)
        )
    with op.batch_alter_table("messages") as batch_op:
        batch_op.add_column(
            sa.Column("kj", sa.String(length=36), server_default="kj", nullable=False)
        )

    op.create_table(
        "courses",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("kj", sa.String(length=36), server_default="kj", nullable=False),
        sa.Column("price", sa.Numeric(10, 2), server_default="0.00", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.CheckConstraint("price >= 0", name="ck_courses_price_nonnegative"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code", name="uq_courses_code"),
        comment="课程主表",
    )
    op.create_table(
        "lessons",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("course_id", sa.String(length=36), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("content", sa.Text(), nullable=True),
        sa.Column("order_index", sa.Integer(), nullable=False),
        sa.Column("kj", sa.String(length=36), server_default="kj", nullable=False),
        sa.Column("duration_minutes", sa.Integer(), server_default="1", nullable=False),
        sa.Column("is_preview", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint("duration_minutes > 0", name="ck_lessons_duration_positive"),
        sa.CheckConstraint("order_index >= 0", name="ck_lessons_order_nonnegative"),
        sa.ForeignKeyConstraint(
            ["course_id"],
            ["courses.id"],
            name="fk_lessons_course_id_courses",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("course_id", "order_index", name="uq_lessons_course_order"),
        comment="课程课时表",
    )
    op.create_index("ix_lessons_course_id", "lessons", ["course_id"])
