"""私聊里的 AI 助手智能体（docs/design/P3-07 第 6 节）。

- ai_reply（P3-06 的任务）在私聊里调用 run_direct_turn：开始一轮，或从检查点续跑；
- ai_resume（本模块）消费 ai.action.decided：确认或取消后恢复图。

一轮的结果只有三种：停在中断上（写确认卡片，任务结束等待确认）、走到结束（写最终回答，删除线程）、
失败（按任务重试，最后一次仍失败时回复固定文字）。最终回答的 clientMessageId 与 P3-06 相同
（ai:{触发消息 ID}），所以一轮只有一条最终回答。

langgraph 只在这里的函数内导入：worker 启动、queue 命令不加载它。
日志只记元数据（次数、耗时、token、结果），不记消息正文、工具参数和模型输出。
"""

import logging
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import select, update

from app.core.errors import AppError
from app.events.outbox import Outbox
from app.events.types import AiActionDecided, EventType, MessageCreated
from app.modules.ai import actions
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.ai.context import load_context
from app.modules.ai.model import Reply
from app.modules.ai.models import AiAction, AiActionStatus
from app.modules.ai.notices import TEXT_STALE, TEXT_STEP_LIMIT_FALLBACK
from app.modules.ai.tools import ToolEnv
from app.modules.conversations.service import member_ids as conversation_members
from app.modules.messages import service as messages
from app.modules.messages.models import Message
from app.modules.realtime.publisher import RealtimePublisher, publish, publish_to_users
from app.modules.users.models import User
from app.worker.framework import Event, TaskContext, task
from app.worker.tasks import ai_reply as reply

if TYPE_CHECKING:
    from langgraph.graph.state import CompiledStateGraph

    from app.modules.ai.agent import AgentContext

logger = logging.getLogger("im_mall.worker")

EVENT_PROGRESS = "ai.agent.progress"


class AgentSink:
    """把一轮中的事件推给会话成员（第 7 节）；文字增量每 DELTA_INTERVAL_SECONDS 合并一次。"""

    def __init__(
        self,
        realtime: RealtimePublisher,
        member_ids: list[UUID],
        conversation_id: UUID,
        trigger_id: UUID,
        initiator_id: UUID,
    ):
        self._realtime = realtime
        self._members = member_ids
        self._initiator = initiator_id
        self._base = {"conversationId": str(conversation_id), "triggerMessageId": str(trigger_id)}
        self._last_push = 0.0
        self._pending: str | None = None

    async def _push(self, name: str, extra: dict[str, Any] | None = None) -> None:
        await publish_to_users(self._realtime, self._members, name, {**self._base, **(extra or {})})

    async def started(self) -> None:
        self._last_push, self._pending = 0.0, None
        await self._push(reply.EVENT_STARTED)

    async def text(self, current: str) -> None:
        self._pending = current
        if time.monotonic() - self._last_push >= reply.DELTA_INTERVAL_SECONDS:
            self._last_push, self._pending = time.monotonic(), None
            await self._push(reply.EVENT_DELTA, {"text": current})

    async def flush(self) -> None:
        if self._pending is not None:
            text, self._pending = self._pending, None
            await self._push(reply.EVENT_DELTA, {"text": text})

    async def progress(self, text: str) -> None:
        await self._push(EVENT_PROGRESS, {"text": text})

    async def failed(self) -> None:
        await self._push(reply.EVENT_FAILED)

    async def action_updated(self, action: AiAction) -> None:
        payload = actions.updated_payload(action, datetime.now(UTC))
        await publish(self._realtime, self._initiator, actions.EVENT_ACTION_UPDATED, payload)


# ---- 写回复与卡片 ----


async def _final_exists(ctx: TaskContext, trigger_id: UUID) -> bool:
    async with ctx.session_factory() as db:
        found = await db.scalar(
            select(Message.id).where(
                Message.sender_id == AI_ASSISTANT_ID,
                Message.client_message_id == reply._client_message_id(trigger_id),
            )
        )
    return found is not None


async def _write_final(
    ctx: TaskContext, conversation_id: UUID, trigger_id: UUID, text: str
) -> bool:
    """以 AI 助手身份写最终回答。会话已不允许它发言时放弃，返回 False。"""
    async with ctx.session_factory() as db:
        bot = await db.get(User, AI_ASSISTANT_ID)
        assert bot is not None, "AI 助手账号不存在：迁移 e62522f3301c 没有执行"
        try:
            result = await messages.send_message(
                db,
                bot,
                conversation_id,
                reply._client_message_id(trigger_id),
                text,
                datetime.now(UTC),
                outbox=Outbox(ctx.settings.queue_enabled),
            )
        except AppError:
            return False
    if result.created:
        await publish_to_users(
            ctx.realtime,
            result.member_ids,
            reply.EVENT_MESSAGE_CREATED,
            result.message.model_dump(mode="json", by_alias=True),
        )
    return True


async def _write_card(
    ctx: TaskContext, conversation_id: UUID, trigger_id: UUID, initiator_id: UUID, pending: dict
) -> None:
    out, members, created = await actions.create_card(
        ctx.session_factory,
        conversation_id=conversation_id,
        trigger_id=trigger_id,
        initiator_id=initiator_id,
        pending=pending,
        now=datetime.now(UTC),
        outbox=Outbox(ctx.settings.queue_enabled),
    )
    if created:
        await publish_to_users(
            ctx.realtime,
            members,
            reply.EVENT_MESSAGE_CREATED,
            out.model_dump(mode="json", by_alias=True),
        )


# ---- 驱动一次运行 ----


def _log(
    phase: str,
    conversation_id: UUID,
    trigger_id: UUID,
    attempt: int,
    started: float,
    agent_ctx: AgentContext | None,
    fields: dict[str, Any],
) -> None:
    stats = agent_ctx.stats if agent_ctx is not None else None
    merged: dict[str, Any] = {
        "model_calls": stats.model_calls if stats else 0,
        "tool_calls": stats.tool_calls if stats else 0,
        "input_tokens": stats.input_tokens if stats else None,
        "output_tokens": stats.output_tokens if stats else None,
        "first_token_ms": stats.first_token_ms if stats else None,
        **fields,
    }
    extra = " ".join(f"{k}={'-' if v is None else v}" for k, v in merged.items())
    logger.info(
        "ai_turn_done conversation_id=%s trigger_message_id=%s phase=%s attempt=%d "
        "duration_ms=%d %s",
        conversation_id,
        trigger_id,
        phase,
        attempt,
        (time.monotonic() - started) * 1000,
        extra,
    )


async def _drive(
    ctx: TaskContext,
    attempt: int,
    phase: str,
    graph: CompiledStateGraph,
    agent_ctx: AgentContext,
    conversation_id: UUID,
    initiator_id: UUID,
    **kwargs: Any,
) -> None:
    from app.modules.ai import agent

    started = time.monotonic()
    trigger_id = agent_ctx.trigger_message_id
    sink = agent_ctx.sink
    assert isinstance(sink, AgentSink)
    try:
        outcome = await agent.run(graph, trigger_id, agent_ctx, **kwargs)
    except Exception as exc:
        fixed = reply._fatal(exc)
        last_attempt = attempt > len(ctx.task.retry_delays)
        if fixed is None and not last_attempt:
            await sink.failed()
            _log(
                phase,
                conversation_id,
                trigger_id,
                attempt,
                started,
                agent_ctx,
                {"result": "retry", "error": type(exc).__name__},
            )
            raise reply.AiReplyError(type(exc).__name__) from exc
        if fixed is not None:
            logger.error(
                "ai_reply_rejected status=%s error=%s",
                getattr(exc, "status_code", None),
                type(exc).__name__,
            )
        text = fixed or reply.TEXT_FAILED
        await _write_final(ctx, conversation_id, trigger_id, text)
        await agent.delete_thread(graph, trigger_id)
        result = "refusal" if text == reply.TEXT_REFUSED else "failed"
        _log(
            phase,
            conversation_id,
            trigger_id,
            attempt,
            started,
            agent_ctx,
            {"result": result, "error": type(exc).__name__},
        )
        return

    if outcome.paused is not None:
        await _write_card(ctx, conversation_id, trigger_id, initiator_id, outcome.paused)
        _log(phase, conversation_id, trigger_id, attempt, started, agent_ctx, {"result": "paused"})
        return

    final = outcome.final
    assert final is not None
    content = final.content if isinstance(final.content, str) else ""
    finish = (final.response_metadata or {}).get("finish_reason")
    text = reply._final_text(Reply(text=content, finish_reason=finish))
    if agent_ctx.stats.step_limit and text == reply.TEXT_REFUSED:
        text = TEXT_STEP_LIMIT_FALLBACK
    written = await _write_final(ctx, conversation_id, trigger_id, text)
    await agent.delete_thread(graph, trigger_id)
    if not written:
        result = "dropped"
    elif agent_ctx.stats.step_limit:
        result = "step_limit"
    else:
        result = "refusal" if text == reply.TEXT_REFUSED else "ok"
    _log(
        phase,
        conversation_id,
        trigger_id,
        attempt,
        started,
        agent_ctx,
        {"result": result, "finish_reason": finish},
    )


def _agent_context(
    ctx: TaskContext, initiator_id: UUID, trigger_id: UUID, sink: AgentSink
) -> AgentContext:
    from app.modules.ai.agent import AgentContext

    env = ToolEnv(
        user_id=initiator_id,
        session_factory=ctx.session_factory,
        redis=ctx.redis,
        realtime=ctx.realtime,
        settings=ctx.settings,
    )
    model = reply.get_chat_model(ctx.settings)
    return AgentContext(env=env, trigger_message_id=trigger_id, model=model, sink=sink)  # pyright: ignore[reportArgumentType]


# ---- ai_reply 的私聊分支 ----


async def run_direct_turn(
    ctx: TaskContext,
    event: Event[MessageCreated],
    trigger_seq: int,
    member_ids: list[UUID],
) -> None:
    """私聊的一轮对话（6.1 节）：新开始、续跑或补写卡片。额度已由 ai_reply 扣过。"""
    from app.modules.ai import agent
    from app.modules.ai.model import to_langchain

    payload = event.payload
    conversation_id, trigger_id, initiator_id = (
        payload.conversation_id,
        payload.message_id,
        payload.sender_id,
    )
    graph = agent.build_graph(ctx.session_factory)
    state = await agent.thread_state(graph, trigger_id)
    sink = AgentSink(ctx.realtime, member_ids, conversation_id, trigger_id, initiator_id)

    if state.paused is not None:
        # 上一次尝试停在中断上，但卡片可能没写成功：补写（幂等）。
        await _write_card(ctx, conversation_id, trigger_id, initiator_id, state.paused)
        return
    if state.exists and not state.unfinished:
        # 走到了结束但最终回答没写成：补写。
        final = state.final
        content = final.content if final is not None and isinstance(final.content, str) else ""
        await _write_final(ctx, conversation_id, trigger_id, content or reply.TEXT_FAILED)
        await agent.delete_thread(graph, trigger_id)
        return

    agent_ctx = _agent_context(ctx, initiator_id, trigger_id, sink)
    if state.exists:
        # 上一次尝试中途失败：从最新的检查点续跑，已完成的步骤不再执行。
        await _drive(ctx, event.attempt, "start", graph, agent_ctx, conversation_id, initiator_id)
        return
    if await _final_exists(ctx, trigger_id):
        return

    # 新的一轮：先取消这个私聊里待确认的卡片（Q5），旧线程不再恢复。
    now = datetime.now(UTC)
    for old in await actions.cancel_pending(ctx.session_factory, conversation_id, now):
        await sink.action_updated(old)
        await agent.delete_thread(graph, old.trigger_message_id)

    async with ctx.session_factory() as db:
        context = await load_context(db, conversation_id, trigger_seq)
    # to_langchain 会加上 P3-06 的系统提示；智能体在 agent 节点里加自己的系统提示，这里去掉。
    history = to_langchain(context)[1:]
    await _drive(
        ctx,
        event.attempt,
        "start",
        graph,
        agent_ctx,
        conversation_id,
        initiator_id,
        messages=history,
    )


# ---- 确认或取消后恢复 ----


@task(
    name="ai_resume",
    events=[EventType.AI_ACTION_DECIDED],
    retry_delays=(10, 60),
    prefetch=2,
    timeout=300,
)
async def ai_resume(ctx: TaskContext, event: Event[AiActionDecided]) -> None:
    """4.4 节：按卡片的决定恢复图；已过了中断就从检查点续跑；线程已不在就说明操作已失效。"""
    if not ctx.settings.ai_enabled:
        return
    from app.modules.ai import agent

    async with ctx.session_factory() as db:
        action = await db.get(AiAction, event.payload.action_id)
        if action is None or action.status == AiActionStatus.PENDING:
            return
        members = await conversation_members(db, action.conversation_id)
    trigger_id, conversation_id = action.trigger_message_id, action.conversation_id

    graph = agent.build_graph(ctx.session_factory)
    state = await agent.thread_state(graph, trigger_id)
    sink = AgentSink(ctx.realtime, members, conversation_id, trigger_id, action.initiator_id)

    if state.paused is not None:
        if state.paused.get("toolCallId") != action.tool_call_id:
            return  # 不是这张卡片对应的中断
        decision = "cancel" if action.status == AiActionStatus.CANCELLED else "confirm"
        agent_ctx = _agent_context(ctx, action.initiator_id, trigger_id, sink)
        await _drive(
            ctx,
            event.attempt,
            "resume",
            graph,
            agent_ctx,
            conversation_id,
            action.initiator_id,
            resume={"actionId": str(action.id), "decision": decision},
        )
        return
    if state.unfinished:
        agent_ctx = _agent_context(ctx, action.initiator_id, trigger_id, sink)
        await _drive(
            ctx, event.attempt, "resume", graph, agent_ctx, conversation_id, action.initiator_id
        )
        return
    if state.exists or await _final_exists(ctx, trigger_id):
        return

    # 线程已不在（被清理或被新的一轮取代）：确认的操作不再执行。
    if action.status == AiActionStatus.CONFIRMED:
        async with ctx.session_factory() as db:
            changed = await db.execute(
                update(AiAction)
                .where(AiAction.id == action.id, AiAction.status == AiActionStatus.CONFIRMED)
                .values(
                    status=AiActionStatus.FAILED,
                    result_text="操作已失效",
                    finished_at=datetime.now(UTC),
                )
            )
            await db.commit()
            refreshed = await db.get(AiAction, action.id)
        if changed.rowcount and refreshed is not None:  # pyright: ignore[reportAttributeAccessIssue]
            await sink.action_updated(refreshed)
            await _write_final(ctx, conversation_id, trigger_id, TEXT_STALE)
            logger.info("ai_action_stale action_id=%s", action.id)
