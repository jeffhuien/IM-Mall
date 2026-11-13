"""add mall user links

用户表同步（docs/design/P1-05）：主站用户到商城用户的映射与同步状态。
主站是唯一事实来源；本表只存映射、同步状态和最近一次失败原因，不存商城业务数据。

Revision ID: 91037c12f322
Revises: 5f0c3a9d7e21
Create Date: 2026-11-13 17:22:59.281713

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "91037c12f322"
down_revision: str | None = "5f0c3a9d7e21"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mall_user_links",
        sa.Column(
            "user_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="主站用户 ID；用户删除时映射一并删除",
        ),
        sa.Column(
            "mall_user_id",
            sa.String(length=64),
            nullable=True,
            comment="商城用户 ID（Better Auth 的 user.id），首次同步成功后写入",
        ),
        sa.Column(
            "mall_email",
            sa.String(length=254),
            nullable=True,
            comment="最近一次同步给商城的邮箱；演示账号为合成地址",
        ),
        sa.Column(
            "state",
            sa.Enum("pending", "synced", "failed", name="mallsyncstate"),
            server_default=sa.text("'pending'"),
            nullable=False,
            comment="同步状态：pending 待推送；synced 已同步；failed 失败待重试",
        ),
        sa.Column(
            "attempts",
            sa.SmallInteger(),
            server_default=sa.text("0"),
            nullable=False,
            comment="连续失败次数，成功后清零",
        ),
        sa.Column(
            "last_error",
            sa.String(length=500),
            nullable=True,
            comment="最近一次失败原因（已截断），成功后清空",
        ),
        sa.Column(
            "next_attempt_at",
            mysql.DATETIME(fsp=6),
            nullable=True,
            comment="下次重试时间（UTC）；NULL 表示可立即处理",
        ),
        sa.Column(
            "synced_at",
            mysql.DATETIME(fsp=6),
            nullable=True,
            comment="最近一次同步成功的时间（UTC）",
        ),
        sa.Column(
            "created_at",
            mysql.DATETIME(fsp=6),
            server_default=sa.text("CURRENT_TIMESTAMP(6)"),
            nullable=False,
            comment="创建时间（UTC）",
        ),
        sa.Column(
            "updated_at",
            mysql.DATETIME(fsp=6),
            server_default=sa.text("CURRENT_TIMESTAMP(6)"),
            nullable=False,
            comment="最后修改时间（UTC），由应用维护",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_mall_user_links_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_mall_user_links")),
        sa.UniqueConstraint("mall_user_id", name=op.f("uq_mall_user_links_mall_user_id")),
        comment="主站用户与商城用户的映射和同步状态；主站是唯一事实来源",
    )
    op.create_index(
        "ix_mall_user_links_state_next_attempt_at",
        "mall_user_links",
        ["state", "next_attempt_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_mall_user_links_state_next_attempt_at", table_name="mall_user_links")
    op.drop_table("mall_user_links")
