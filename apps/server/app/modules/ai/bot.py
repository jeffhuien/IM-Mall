"""内置机器人账号“AI 助手”（docs/design/P3-06 第 2 节）。

账号由迁移插入，ID 固定。只有这一个机器人（PRD 3.6 不做多个机器人），所以展示时按 ID 判断，
查询时（搜索、商城同步）按 users.is_bot 过滤。
"""

from uuid import UUID

AI_ASSISTANT_ID = UUID("01a20000-0000-7000-8000-00000000a1a1")
AI_ASSISTANT_USERNAME = "ai_assistant"
AI_ASSISTANT_NAME = "AI 助手"


def is_ai_assistant(user_id: UUID | None) -> bool:
    return user_id == AI_ASSISTANT_ID
