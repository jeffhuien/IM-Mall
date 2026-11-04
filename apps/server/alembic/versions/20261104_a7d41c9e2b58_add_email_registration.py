"""add email registration

users 新增 email（唯一，可为空：演示账号没有邮箱）；新建 email_verification_codes 保存注册验证码。

Revision ID: a7d41c9e2b58
Revises: 52b3e295f95c
Create Date: 2026-11-04 22:10:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "a7d41c9e2b58"
down_revision: str | None = "52b3e295f95c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "email",
            sa.String(length=254),
            nullable=True,
            comment="邮箱（小写），注册时验证过；演示账号为 NULL",
        ),
    )
    op.create_unique_constraint(op.f("uq_users_email"), "users", ["email"])
    op.create_table(
        "email_verification_codes",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False, comment="验证码 ID"),
        sa.Column("email", sa.String(length=254), nullable=False, comment="收件邮箱（小写）"),
        sa.Column(
            "purpose",
            sa.Enum("register", name="emailcodepurpose"),
            nullable=False,
            comment="用途：register 注册",
        ),
        sa.Column(
            "code_hash",
            mysql.CHAR(length=64),
            nullable=False,
            comment="SHA-256(邮箱:验证码) 的十六进制；明文只出现在邮件中",
        ),
        sa.Column(
            "request_ip",
            sa.String(length=45),
            nullable=False,
            comment="请求发送的来源 IP，用于限流",
        ),
        sa.Column(
            "failed_attempts",
            sa.SmallInteger(),
            server_default=sa.text("0"),
            nullable=False,
            comment="校验失败次数，达到上限后作废",
        ),
        sa.Column(
            "expires_at",
            mysql.DATETIME(fsp=6),
            nullable=False,
            comment="过期时间（UTC）= 发送时间 + 10 分钟",
        ),
        sa.Column(
            "consumed_at",
            mysql.DATETIME(fsp=6),
            nullable=True,
            comment="使用时间（UTC）；NULL 表示尚未使用",
        ),
        sa.Column(
            "created_at",
            mysql.DATETIME(fsp=6),
            server_default=sa.text("CURRENT_TIMESTAMP(6)"),
            nullable=False,
            comment="发送时间（UTC）",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_email_verification_codes")),
        comment="邮箱验证码：一次发送一行，只存哈希；同一邮箱同一用途只有最新一行有效",
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )
    op.create_index(
        "ix_email_codes_email_purpose_created_at",
        "email_verification_codes",
        ["email", "purpose", "created_at"],
    )
    op.create_index(
        "ix_email_codes_request_ip_created_at",
        "email_verification_codes",
        ["request_ip", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_email_codes_request_ip_created_at", table_name="email_verification_codes")
    op.drop_index("ix_email_codes_email_purpose_created_at", table_name="email_verification_codes")
    op.drop_table("email_verification_codes")
    op.drop_constraint(op.f("uq_users_email"), "users", type_="unique")
    op.drop_column("users", "email")
