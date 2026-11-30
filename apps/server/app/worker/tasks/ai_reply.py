"""AI 助手回复（docs/design/P3-06 第 4 节）：消费 message.created，私聊或群里被 @ 时生成回复。

私聊里走智能体（docs/design/P3-07，app/worker/tasks/ai_agent.py），可以调用工具；群聊只聊天。

一轮对话：判断是否触发 → 额度 → 读上下文 → 流式调用模型并推送 → 以 AI 助手身份写入一条消息。
回复的 clientMessageId 固定为 ai:{触发消息 ID}：send_message 对重复的 clientMessageId 返回已有
消息，任务重试、重复投递都只有一条回复。流式增量只经 Socket.IO 推送，不落库。

日志只记元数据（次数、耗时、token、结果），不记消息正文、上下文和模型输出（PRD 3.6）。
"""

import logging
import time
from datetime import UTC, datetime
from uuid import UUID

from redis.exceptions import RedisError
from sqlalchemy import select

from app.core.errors import AppError
from app.events.outbox import Outbox
from app.events.types import EventType, MessageCreated
from app.modules.ai import quota
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.ai.context import load_context
from app.modules.ai.model import Reply, get_chat_model, stream_reply
from app.modules.ai.notices import TEXT_FAILED, TEXT_QUOTA_ALL, TEXT_QUOTA_USER, TEXT_REFUSED
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.messages import service as messages
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.messages.schemas import CONTENT_MAX
from app.modules.realtime.publisher import publish_to_users
from app.modules.users.models import User
from app.worker.framework import Event, TaskContext, task

logger = logging.getLogger("im_mall.worker")

# 与 app/modules/realtime/handlers.py 的 EVENT_MESSAGE_CREATED 相同；不导入 Socket.IO 处理器模块。
EVENT_MESSAGE_CREATED = "message.created"
EVENT_STARTED = "ai.reply.started"
EVENT_DELTA = "ai.reply.delta"
EVENT_FAILED = "ai.reply.failed"
# 流式推送的最小间隔：期间到达的文字合并成一次推送（Q3）。
DELTA_INTERVAL_SECONDS = 0.3

TRUNCATED_SUFFIX = "……（回答过长，已截断）"


class AiReplyError(Exception):
    """本次尝试调用模型失败，按任务的重试间隔重试（异常信息不含用户内容）。"""


def _client_message_id(trigger_id: UUID) -> str:
    return f"ai:{trigger_id.hex}"


def _final_text(reply: Reply) -> str:
    text = reply.text.strip()
    if reply.finish_reason == "content_filter" or not text:
        return TEXT_REFUSED
    if reply.finish_reason == "length" or len(text) > CONTENT_MAX:
        return text[: CONTENT_MAX - len(TRUNCATED_SUFFIX)] + TRUNCATED_SUFFIX
    return text


def _with_mention(prefix: str, text: str) -> str:
    """加上“@提问人 ”，总长度仍不超过消息上限（超出时截断正文）。"""
    if not prefix:
        return text
    room = CONTENT_MAX - len(prefix)
    if len(text) > room:
        text = text[: room - len(TRUNCATED_SUFFIX)] + TRUNCATED_SUFFIX
    return prefix + text


def _fatal(exc: Exception) -> str | None:
    """不会因为重试变好的错误：返回要回复的固定文字；可以重试的返回 None。"""
    status = getattr(exc, "status_code", None)
    if status == 400:
        # 请求被服务商拒绝（含内容审核）：重试结果一样。
        return TEXT_REFUSED
    if status in (401, 402, 403, 404):
        # key 无效、余额不足、无权限、模型不存在：配置问题，重试也没用。
        return TEXT_FAILED
    return None


@task(
    name="ai_reply",
    events=[EventType.MESSAGE_CREATED],
    retry_delays=(10, 60),
    prefetch=2,
    # 私聊的智能体一轮最多 7 次模型调用（docs/design/P3-07 6.1 节）。
    timeout=300,
)
async def ai_reply(ctx: TaskContext, event: Event[MessageCreated]) -> None:
    payload = event.payload
    settings = ctx.settings
    if not settings.ai_enabled or payload.type != MessageType.TEXT:
        return
    if payload.sender_id == AI_ASSISTANT_ID:
        return

    # 1. 是否触发（4.1 节）。
    async with ctx.session_factory() as db:
        trigger = await db.get(Message, payload.message_id)
        if trigger is None or trigger.recalled_at is not None:
            return
        kind = await db.scalar(
            select(Conversation.type).where(Conversation.id == payload.conversation_id)
        )
        bot_muted = await db.scalar(
            select(ConversationMember.muted).where(
                ConversationMember.conversation_id == payload.conversation_id,
                ConversationMember.user_id == AI_ASSISTANT_ID,
            )
        )
        if kind is None or bot_muted is None or bot_muted:
            return
        if kind == ConversationType.GROUP:
            mentioned = await db.scalar(
                select(MessageMention.user_id).where(
                    MessageMention.message_id == trigger.id,
                    MessageMention.user_id == AI_ASSISTANT_ID,
                )
            )
            if mentioned is None:
                return
        trigger_seq = trigger.seq
        # 群聊里回复时 @提问人（docs/design/P3-06 4.5 节）：正文以“@昵称 ”开头，并登记为提及。
        mention_prefix = ""
        if kind == ConversationType.GROUP:
            asker = await db.scalar(select(User.display_name).where(User.id == payload.sender_id))
            mention_prefix = f"@{asker} " if asker else ""
        member_ids = list(
            await db.scalars(
                select(ConversationMember.user_id).where(
                    ConversationMember.conversation_id == payload.conversation_id
                )
            )
        )

    started = time.monotonic()
    conversation_id = payload.conversation_id
    trigger_id = payload.message_id
    base = {"conversationId": str(conversation_id), "triggerMessageId": str(trigger_id)}
    log_fields: dict[str, object] = {"result": "ok", "model": settings.ai_model}

    async def push(name: str, extra: dict | None = None) -> None:
        await publish_to_users(ctx.realtime, member_ids, name, {**base, **(extra or {})})

    # 2. 额度（4.2 节）：只在第一次尝试时计数，重试不重复扣。
    text: str | None = None
    if event.attempt == 1:
        try:
            result = await quota.consume(
                ctx.redis,
                payload.sender_id,
                datetime.now(UTC),
                user_limit=settings.ai_user_daily_limit,
                global_limit=settings.ai_global_daily_limit,
            )
        except RedisError as exc:
            logger.warning("ai_quota_unavailable error=%s", type(exc).__name__)
            result = quota.QuotaResult.ALL
        if result == quota.QuotaResult.USER:
            text, log_fields["result"] = TEXT_QUOTA_USER, "quota_user"
        elif result == quota.QuotaResult.ALL:
            text, log_fields["result"] = TEXT_QUOTA_ALL, "quota_all"

    # 3. 私聊走智能体（docs/design/P3-07）：可以调用工具，最终回答由它写入。
    if text is None and kind == ConversationType.DIRECT:
        from app.worker.tasks import ai_agent

        await ai_agent.run_direct_turn(ctx, event, trigger_seq, member_ids)
        return

    # 3b. 群聊：调用模型并流式推送（4.4、4.5 节），不绑定工具（P3 PRD 3.7）。
    if text is None:
        async with ctx.session_factory() as db:
            context = await load_context(db, conversation_id, trigger_seq)
        await push(EVENT_STARTED)
        last_push = 0.0
        pending: str | None = None

        async def on_text(current: str) -> None:
            nonlocal last_push, pending
            pending = current
            if time.monotonic() - last_push >= DELTA_INTERVAL_SECONDS:
                last_push, pending = time.monotonic(), None
                await push(EVENT_DELTA, {"text": mention_prefix + current})

        try:
            reply = await stream_reply(get_chat_model(settings), context, on_text)
        except Exception as exc:
            fixed = _fatal(exc)
            last_attempt = event.attempt > len(ctx.task.retry_delays)
            log_fields["error"] = type(exc).__name__
            if fixed is None and not last_attempt:
                await push(EVENT_FAILED)
                _log(
                    conversation_id,
                    trigger_id,
                    event.attempt,
                    started,
                    {**log_fields, "result": "retry"},
                )
                raise AiReplyError(type(exc).__name__) from exc
            text = fixed or TEXT_FAILED
            log_fields["result"] = "refusal" if text == TEXT_REFUSED else "failed"
            if fixed is not None:
                logger.error(
                    "ai_reply_rejected status=%s error=%s",
                    getattr(exc, "status_code", None),
                    type(exc).__name__,
                )
        else:
            if pending is not None:
                await push(EVENT_DELTA, {"text": mention_prefix + pending})
            text = _final_text(reply)
            if text == TEXT_REFUSED:
                log_fields["result"] = "refusal"
            log_fields.update(
                finish_reason=reply.finish_reason,
                input_tokens=reply.input_tokens,
                output_tokens=reply.output_tokens,
                first_token_ms=reply.first_token_ms,
            )

    # 4. 以 AI 助手身份写入，和人发的消息一样分配 seq、按成员投递（第 1 节）。
    async with ctx.session_factory() as db:
        bot = await db.get(User, AI_ASSISTANT_ID)
        assert bot is not None, "AI 助手账号不存在：迁移 e62522f3301c 没有执行"
        try:
            result = await messages.send_message(
                db,
                bot,
                conversation_id,
                _client_message_id(trigger_id),
                _with_mention(mention_prefix, text),
                datetime.now(UTC),
                outbox=Outbox(settings.queue_enabled),
                mentions=[payload.sender_id] if mention_prefix else None,
            )
        except AppError as exc:
            # 生成期间 AI 助手被移出群或被禁言：不再回复，也不重试。
            _log(
                conversation_id,
                trigger_id,
                event.attempt,
                started,
                {**log_fields, "result": "dropped", "error": exc.code.name},
            )
            return
    if result.created:
        await publish_to_users(
            ctx.realtime,
            result.member_ids,
            EVENT_MESSAGE_CREATED,
            result.message.model_dump(mode="json", by_alias=True),
        )
    _log(conversation_id, trigger_id, event.attempt, started, log_fields)


def _log(
    conversation_id: UUID,
    trigger_id: UUID,
    attempt: int,
    started: float,
    fields: dict[str, object],
) -> None:
    extra = " ".join(f"{k}={'-' if v is None else v}" for k, v in fields.items())
    logger.info(
        "ai_reply_done conversation_id=%s trigger_message_id=%s attempt=%d duration_ms=%d %s",
        conversation_id,
        trigger_id,
        attempt,
        (time.monotonic() - started) * 1000,
        extra,
    )
