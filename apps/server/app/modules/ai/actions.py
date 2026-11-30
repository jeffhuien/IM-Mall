"""确认卡片（docs/design/P3-07 第 4 节）：写卡片、确认与取消、确认后执行。

状态变化都是带条件的 UPDATE … WHERE status = 旧状态，并发时只有一方成功（4.3 节）。
卡片的参数、群名、附言是用户内容，不写日志。
"""

import hashlib
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.db.ids import new_id
from app.events.outbox import Outbox
from app.events.types import AiActionDecided, EventType
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.ai.models import AiAction, AiActionStatus, AiActionTool
from app.modules.ai.schemas import AiActionOut, AiActionState, action_out
from app.modules.ai.tools import ToolEnv, WriteResult, execute_write, write_result
from app.modules.messages import service as messages
from app.modules.messages.models import Message, MessageType
from app.modules.messages.schemas import CONTENT_MAX, MessageOut
from app.modules.realtime.publisher import RealtimePublisher, publish
from app.modules.users.models import User

logger = logging.getLogger("im_mall.ai")

EVENT_ACTION_UPDATED = "ai.action.updated"
ACTION_TTL = timedelta(minutes=10)

TEXT_SUPERSEDED = "已被新的消息取代"
TEXT_CANCELLED = "已取消"
TEXT_UNKNOWN = "执行结果未知，请在会话列表中查看"

Decision = Literal["confirm", "cancel"]


def card_client_message_id(trigger_id: UUID, tool_call_id: str) -> str:
    """卡片消息的幂等键：同一轮的同一个工具调用只有一张卡片（4.2 节）。不超过 64 个字符。"""
    digest = hashlib.sha256(tool_call_id.encode()).hexdigest()[:16]
    return f"aa:{trigger_id.hex}:{digest}"


def updated_payload(action: AiAction, now: datetime) -> dict[str, Any]:
    return {
        "conversationId": str(action.conversation_id),
        "messageId": str(action.message_id),
        "action": action_out(action, now).model_dump(mode="json", by_alias=True),
    }


# ---- 发卡片（worker）----


async def create_card(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    conversation_id: UUID,
    trigger_id: UUID,
    initiator_id: UUID,
    pending: dict[str, Any],
    now: datetime,
    outbox: Outbox,
) -> tuple[MessageOut, list[UUID], bool]:
    """以 AI 助手身份写卡片消息和 ai_actions（同一事务）。返回 (消息, 成员, 是否新写入)。"""
    tool_call_id: str = pending["toolCallId"]
    content = pending["summary"][:CONTENT_MAX]

    def add_action(db: AsyncSession, message: Message) -> None:
        db.add(
            AiAction(
                id=new_id(),
                conversation_id=conversation_id,
                message_id=message.id,
                trigger_message_id=trigger_id,
                tool_call_id=tool_call_id,
                initiator_id=initiator_id,
                tool=AiActionTool(pending["tool"]),
                args=pending["args"],
                items=pending["items"],
                status=AiActionStatus.PENDING,
                created_at=now,
                expires_at=now + ACTION_TTL,
            )
        )

    async with session_factory() as db:
        bot = await db.get(User, AI_ASSISTANT_ID)
        assert bot is not None, "AI 助手账号不存在"
        result = await messages.send_message(
            db,
            bot,
            conversation_id,
            card_client_message_id(trigger_id, tool_call_id),
            content,
            now,
            outbox=outbox,
            kind=MessageType.AI_ACTION,
            on_insert=add_action,
        )
        action = await db.scalar(select(AiAction).where(AiAction.message_id == result.message.id))
        out = result.message
        if action is not None:
            out = out.model_copy(update={"action": action_out(action, now)})
    return out, result.member_ids, result.created


async def cancel_pending(
    session_factory: async_sessionmaker[AsyncSession], conversation_id: UUID, now: datetime
) -> list[AiAction]:
    """同一私聊开始新一轮时，取消还在待确认的卡片（4.3 节，Q5）。返回被取消的卡片。"""
    async with session_factory() as db:
        rows = list(
            await db.scalars(
                select(AiAction)
                .where(
                    AiAction.conversation_id == conversation_id,
                    AiAction.status == AiActionStatus.PENDING,
                )
                .with_for_update()
            )
        )
        if not rows:
            await db.rollback()
            return []
        await db.execute(
            update(AiAction)
            .where(AiAction.id.in_([row.id for row in rows]))
            .values(status=AiActionStatus.CANCELLED, result_text=TEXT_SUPERSEDED, decided_at=now)
        )
        await db.commit()
        for row in rows:
            row.status = AiActionStatus.CANCELLED
            row.result_text = TEXT_SUPERSEDED
            row.decided_at = now
    for row in rows:
        logger.info(
            "ai_action_cancelled action_id=%s user_id=%s tool=%s reason=superseded",
            row.id,
            row.initiator_id,
            row.tool.value,
        )
    return rows


# ---- 确认与取消（API）----


def _conflict(message: str, current: AiActionOut) -> AppError:
    return AppError(
        ErrorCode.CONFLICT,
        message,
        data={"action": current.model_dump(mode="json", by_alias=True)},
    )


async def decide(
    db: AsyncSession,
    realtime: RealtimePublisher,
    outbox: Outbox,
    me: UUID,
    action_id: UUID,
    decision: Decision,
    now: datetime,
) -> AiActionOut:
    """发起人确认或取消（4.4 节）。重复同一个决定返回当前状态；冲突时 409 并带当前状态。"""
    action = await db.scalar(
        select(AiAction)
        .where(AiAction.id == action_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if action is None or action.initiator_id != me:
        await db.rollback()
        raise AppError(ErrorCode.NOT_FOUND, "操作不存在")

    # 回滚会让 ORM 对象过期，先取出当前状态。
    current = action_out(action, now)
    state = current.status
    decided = {AiActionState.CONFIRMED, AiActionState.EXECUTING}
    finished = {AiActionState.SUCCEEDED, AiActionState.FAILED}
    if decision == "confirm" and state in decided | finished:
        await db.rollback()
        return current
    if decision == "cancel" and state == AiActionState.CANCELLED:
        await db.rollback()
        return current
    if state != AiActionState.PENDING:
        action_id_, tool_ = action.id, action.tool.value
        await db.rollback()
        message = {
            AiActionState.EXPIRED: "操作已过期",
            AiActionState.CANCELLED: "操作已取消",
        }.get(state, "操作已处理")
        logger.info(
            "ai_action_rejected action_id=%s user_id=%s tool=%s decision=%s state=%s",
            action_id_,
            me,
            tool_,
            decision,
            state.value,
        )
        raise _conflict(message, current)

    action.status = AiActionStatus.CONFIRMED if decision == "confirm" else AiActionStatus.CANCELLED
    action.decided_at = now
    if decision == "cancel":
        action.result_text = TEXT_CANCELLED
    outbox.add(db, EventType.AI_ACTION_DECIDED, AiActionDecided(action_id=action.id), now=now)
    await db.commit()
    logger.info(
        "ai_action_decided action_id=%s user_id=%s tool=%s decision=%s",
        action.id,
        me,
        action.tool.value,
        decision,
    )
    await publish(realtime, me, EVENT_ACTION_UPDATED, updated_payload(action, now))
    return action_out(action, now)


# ---- 确认后执行（worker，approval 节点）----


def _stored_result(action: AiAction) -> str:
    return write_result(
        WriteResult(
            ok=action.status == AiActionStatus.SUCCEEDED,
            text=action.result_text or "",
            conversation_id=action.result_conversation_id,
        )
    )


async def execute_confirmed(
    env: ToolEnv,
    action_id: UUID,
    on_updated: Callable[[AiAction], Awaitable[None]],
) -> str:
    """抢执行权（confirmed → executing）后以发起人身份执行，结果写回卡片；返回交给模型的结果。

    没抢到（重复投递）：已有结果用已有结果；仍是 executing（上次执行中崩溃）就告诉模型结果未知，
    不重新执行，避免重复建群（4.4 节）。
    """
    async with env.session_factory() as db:
        claimed = await db.execute(
            update(AiAction)
            .where(AiAction.id == action_id, AiAction.status == AiActionStatus.CONFIRMED)
            .values(status=AiActionStatus.EXECUTING)
        )
        await db.commit()
        action = await db.get(AiAction, action_id)
    assert action is not None
    if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]
        if action.status in (AiActionStatus.SUCCEEDED, AiActionStatus.FAILED):
            return _stored_result(action)
        if action.status == AiActionStatus.EXECUTING:
            return write_result(WriteResult(False, TEXT_UNKNOWN))
        return write_result(WriteResult(False, "用户取消了这个操作"))

    started = time.monotonic()
    result = await execute_write(env, action.tool, action.args)
    finished_at = env.clock()
    async with env.session_factory() as db:
        await db.execute(
            update(AiAction)
            .where(AiAction.id == action_id, AiAction.status == AiActionStatus.EXECUTING)
            .values(
                status=AiActionStatus.SUCCEEDED if result.ok else AiActionStatus.FAILED,
                result_text=result.text[:200],
                result_conversation_id=result.conversation_id,
                finished_at=finished_at,
            )
        )
        await db.commit()
        action = await db.get(AiAction, action_id)
    assert action is not None
    logger.info(
        "ai_action_finished action_id=%s user_id=%s tool=%s status=%s duration_ms=%d",
        action.id,
        action.initiator_id,
        action.tool.value,
        action.status.value,
        (time.monotonic() - started) * 1000,
    )
    await on_updated(action)
    return write_result(result)
