"""AI 助手账号（docs/design/P3-06 第 2 节）：users.is_bot，插入固定 ID 的机器人账号。

向前兼容：新列有默认值；旧版本 API 不读它，也不会在搜索里过滤机器人（滚动替换的几十秒内可能
搜到“AI 助手”，可以接受）。插入时已存在则跳过，可以重复执行。

Revision ID: e62522f3301c
Revises: c470ce55241a
Create Date: 2026-11-26 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e62522f3301c"
down_revision: str | None = "c470ce55241a"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# 与 app/modules/ai/bot.py 保持一致；迁移不导入应用代码，避免以后改代码影响历史迁移。
AI_ASSISTANT_ID = "01a20000-0000-7000-8000-00000000a1a1"


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "is_bot",
            sa.Boolean(),
            server_default=sa.text("0"),
            nullable=False,
            comment="是否内置机器人",
        ),
    )
    # password_hash 为 "!"：不是合法的哈希，任何密码都校验失败；登录时也按 is_bot 拒绝。
    op.execute(
        sa.text(
            "INSERT IGNORE INTO users "
            "(id, username, email, display_name, password_hash, status, is_bot) "
            "VALUES (:id, 'ai_assistant', NULL, 'AI 助手', '!', 'active', 1)"
        ).bindparams(id=AI_ASSISTANT_ID)
    )


def downgrade() -> None:
    # 只有测试和本地会回滚：先删除机器人参与的消息与成员关系，再删除账号。
    for statement in (
        "DELETE FROM message_mentions WHERE user_id = :id",
        "DELETE FROM notifications WHERE user_id = :id OR actor_id = :id",
        "DELETE FROM message_mentions WHERE message_id IN "
        "(SELECT id FROM messages WHERE sender_id = :id)",
        "DELETE FROM messages WHERE sender_id = :id",
        "DELETE FROM conversation_members WHERE user_id = :id",
        "DELETE FROM users WHERE id = :id",
    ):
        op.execute(sa.text(statement).bindparams(id=AI_ASSISTANT_ID))
    op.drop_column("users", "is_bot")
