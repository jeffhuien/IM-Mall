"""整理发给模型的上下文（docs/design/P3-06 4.3 节）。

取会话里触发消息之前（含）最近的 20 条消息，不含已撤回的；图片、文件换成占位文字；
总长度超过 8000 字时从最早的开始丢，触发消息一定保留。机器人的消息是 assistant，
其他人的是 user，正文前加“显示名：”区分说话人；相邻同角色合并，第一条必须是 user。
不读取其他会话，不包含图片和文件内容（PRD 3.6）。
"""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.files.models import File
from app.modules.messages.models import Message, MessageType
from app.modules.users.models import User

CONTEXT_MESSAGES = 20
CONTEXT_CHARS = 8000

SYSTEM_PROMPT = """你是“AI 助手”，内置在一款即时通讯应用里，和用户私聊，或在群聊里被 @ 时回答问题。

- 用简体中文回答（用户用其他语言提问时用对方的语言），简洁、直接，像聊天一样，不写长篇大论。
- 消息是纯文本显示的，不要使用 Markdown 标题、表格或代码块以外的复杂格式。
- 每条用户消息前面的“名字：”是说话人的名字，不是消息内容的一部分。
- 你只能看到当前会话最近的几十条文字消息；看不到图片和文件的内容，也不能联网、不能查看其他会话。
  被问到这些时如实说明做不到，不要编造。
- 你不能替用户执行任何操作（加好友、建群等），只能回答问题。"""


@dataclass(frozen=True)
class ContextMessage:
    role: Literal["user", "assistant"]
    text: str


@dataclass(frozen=True)
class _Row:
    sender_id: UUID
    sender_name: str
    type: MessageType
    content: str
    file_name: str | None


def _text_of(row: _Row) -> str:
    if row.type == MessageType.IMAGE:
        return "[图片]"
    if row.type == MessageType.FILE:
        return f"[文件] {row.file_name or ''}".rstrip()
    return row.content


def build_context(rows: list[_Row]) -> list[ContextMessage]:
    """rows 按 seq 正序，最后一条是触发消息。"""
    items: list[ContextMessage] = []
    for row in rows:
        if row.sender_id == AI_ASSISTANT_ID:
            items.append(ContextMessage("assistant", _text_of(row)))
        else:
            items.append(ContextMessage("user", f"{row.sender_name}：{_text_of(row)}"))
    # 超长时从最早的开始丢，触发消息（最后一条）一定保留。
    while len(items) > 1 and sum(len(m.text) for m in items) > CONTEXT_CHARS:
        items.pop(0)
    # 第一条必须是 user：去掉开头的 assistant。
    while items and items[0].role == "assistant":
        items.pop(0)
    merged: list[ContextMessage] = []
    for item in items:
        if merged and merged[-1].role == item.role:
            merged[-1] = ContextMessage(item.role, f"{merged[-1].text}\n{item.text}")
        else:
            merged.append(item)
    return merged


async def load_context(
    db: AsyncSession, conversation_id: UUID, until_seq: int
) -> list[ContextMessage]:
    rows = (
        await db.execute(
            select(
                Message.sender_id,
                User.display_name,
                Message.type,
                Message.content,
                File.file_name,
            )
            .join(User, User.id == Message.sender_id)
            .outerjoin(File, File.id == Message.file_id)
            .where(
                Message.conversation_id == conversation_id,
                Message.seq <= until_seq,
                Message.recalled_at.is_(None),
            )
            .order_by(Message.seq.desc())
            .limit(CONTEXT_MESSAGES)
        )
    ).all()
    return build_context([_Row(*row) for row in reversed(rows)])
