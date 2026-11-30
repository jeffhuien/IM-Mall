"""定时清理（docs/design/P3-05 第 3、4 节）：删除过期的过程数据，每类按批次删除并记录条数。

截止时间在执行时按当前时间计算，删除本身是幂等的：积压后执行、重复执行都不会多删。
保留天数、批大小都是常量，需要调整时改代码（方案第 6 节）。日志只有条数，不含用户内容。
"""

import asyncio
import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, delete, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.storage import Storage
from app.events.models import OutboxEvent, ProcessedEvent
from app.events.types import CleanupPayload, EventType
from app.modules.ai.models import AiCheckpoint, AiCheckpointWrite
from app.modules.auth.models import EmailVerificationCode, RefreshToken
from app.modules.files.models import File, FileStatus
from app.modules.notifications.models import Notification
from app.worker.framework import Event, TaskContext, task

logger = logging.getLogger("im_mall.worker")

BATCH_SIZE = 1000
# 每类每次最多删除的批数；超过的留到第二天（cleanup_capped）。
MAX_BATCHES = 100
# 批与批之间暂停，不长时间占用锁和 I/O。
BATCH_PAUSE_SECONDS = 0.1

OUTBOX_KEEP = timedelta(days=7)
PROCESSED_KEEP = timedelta(days=30)
NOTIFICATION_KEEP = timedelta(days=30)
PENDING_FILE_KEEP = timedelta(days=1)
EMAIL_CODE_KEEP = timedelta(days=7)
REFRESH_TOKEN_KEEP = timedelta(days=7)
# AI 助手的检查点：一轮结束即删，这里只删残余（过期卡片、崩溃留下的，docs/design/P3-07 5.2 节）。
AI_CHECKPOINT_KEEP = timedelta(days=1)


def id_floor(at: datetime) -> UUID:
    """时间戳为 at、其余位全为 0 的 UUID：UUIDv7 主键小于它，说明是在 at 之前生成的（ADR-006）。"""
    return UUID(int=int(at.timestamp() * 1000) << 80)


@dataclass(frozen=True)
class Rule:
    name: str
    # 用来选出一批、再按它删除的列（主键，或带索引的时间列 + 主键）。
    keys: Sequence
    # 排序列：走索引按顺序取一批。
    order_by: Sequence
    where: Callable[[datetime], ColumnElement[bool]]


RULES: tuple[Rule, ...] = (
    Rule(
        "outbox",
        keys=(OutboxEvent.id,),
        order_by=(OutboxEvent.published_at, OutboxEvent.id),
        # 未发布的（published_at IS NULL）永远不删。
        where=lambda now: OutboxEvent.published_at < now - OUTBOX_KEEP,
    ),
    Rule(
        "processed",
        keys=(ProcessedEvent.task, ProcessedEvent.event_id),
        order_by=(ProcessedEvent.processed_at,),
        where=lambda now: ProcessedEvent.processed_at < now - PROCESSED_KEEP,
    ),
    Rule(
        "notifications",
        keys=(Notification.id,),
        order_by=(Notification.id,),
        where=lambda now: (
            (Notification.id < id_floor(now - NOTIFICATION_KEEP))
            & (Notification.created_at < now - NOTIFICATION_KEEP)
        ),
    ),
    Rule(
        "pending_files",
        keys=(File.id,),
        order_by=(File.id,),
        where=lambda now: (
            (File.id < id_floor(now - PENDING_FILE_KEEP))
            & (File.status == FileStatus.PENDING)
            & (File.created_at < now - PENDING_FILE_KEEP)
        ),
    ),
    Rule(
        "email_codes",
        keys=(EmailVerificationCode.id,),
        order_by=(EmailVerificationCode.id,),
        # 验证码 10 分钟过期，使用一定在过期之前，“已使用超过 7 天”被这个条件覆盖。
        where=lambda now: (
            (EmailVerificationCode.id < id_floor(now - EMAIL_CODE_KEEP))
            & (EmailVerificationCode.expires_at < now - EMAIL_CODE_KEEP)
        ),
    ),
    Rule(
        "refresh_tokens",
        keys=(RefreshToken.id,),
        order_by=(RefreshToken.id,),
        where=lambda now: (
            (RefreshToken.id < id_floor(now - REFRESH_TOKEN_KEEP))
            & (RefreshToken.expires_at < now - REFRESH_TOKEN_KEEP)
        ),
    ),
    Rule(
        "ai_checkpoints",
        keys=(AiCheckpoint.thread_id, AiCheckpoint.checkpoint_ns, AiCheckpoint.checkpoint_id),
        order_by=(AiCheckpoint.created_at,),
        where=lambda now: AiCheckpoint.created_at < now - AI_CHECKPOINT_KEEP,
    ),
    Rule(
        "ai_checkpoint_writes",
        keys=(
            AiCheckpointWrite.thread_id,
            AiCheckpointWrite.checkpoint_ns,
            AiCheckpointWrite.checkpoint_id,
            AiCheckpointWrite.task_id,
            AiCheckpointWrite.idx,
        ),
        order_by=(AiCheckpointWrite.created_at,),
        where=lambda now: AiCheckpointWrite.created_at < now - AI_CHECKPOINT_KEEP,
    ),
)


@dataclass
class RuleResult:
    count: int = 0
    capped: bool = False


async def _purge(
    session_factory: async_sessionmaker[AsyncSession],
    rule: Rule,
    now: datetime,
    storage: Storage | None,
) -> RuleResult:
    result = RuleResult()
    for batch in range(MAX_BATCHES):
        async with session_factory() as db:
            rows = (
                await db.execute(
                    select(*rule.keys)
                    .where(rule.where(now))
                    .order_by(*rule.order_by)
                    .limit(BATCH_SIZE)
                )
            ).all()
            if not rows:
                return result
            if rule.name == "pending_files" and storage is not None:
                # 不依赖存储桶的生命周期规则是否配好（Q4）；失败只记日志。
                for (file_id,) in rows:
                    await storage.remove_quietly(f"tmp/{file_id}")
            if len(rule.keys) == 1:
                condition = rule.keys[0].in_([row[0] for row in rows])
            else:
                condition = tuple_(*rule.keys).in_([tuple(row) for row in rows])
            await db.execute(delete(rule.keys[0].table).where(condition))
            await db.commit()
        result.count += len(rows)
        if len(rows) < BATCH_SIZE:
            return result
        if batch + 1 < MAX_BATCHES:
            await asyncio.sleep(BATCH_PAUSE_SECONDS)
    result.capped = True
    return result


async def _count(
    session_factory: async_sessionmaker[AsyncSession], rule: Rule, now: datetime
) -> RuleResult:
    limit = BATCH_SIZE * MAX_BATCHES
    async with session_factory() as db:
        matched = select(rule.keys[0]).where(rule.where(now)).limit(limit + 1).subquery()
        count = await db.scalar(select(func.count()).select_from(matched)) or 0
    return RuleResult(count=min(count, limit), capped=count > limit)


async def run_cleanup(
    session_factory: async_sessionmaker[AsyncSession],
    storage: Storage | None,
    now: datetime,
    *,
    dry_run: bool = False,
) -> dict[str, RuleResult]:
    """按 RULES 依次清理（dry_run 时只统计），返回每类的条数。"""
    results: dict[str, RuleResult] = {}
    for rule in RULES:
        if dry_run:
            results[rule.name] = await _count(session_factory, rule, now)
        else:
            results[rule.name] = await _purge(session_factory, rule, now, storage)
        if results[rule.name].capped:
            logger.warning("cleanup_capped rule=%s count=%d", rule.name, results[rule.name].count)
    return results


@task(
    name="cleanup",
    events=[EventType.OPS_CLEANUP],
    retry_delays=(60, 300),
    prefetch=1,
    timeout=600,
)
async def cleanup(ctx: TaskContext, event: Event[CleanupPayload]) -> None:
    started = time.monotonic()
    results = await run_cleanup(
        ctx.session_factory, ctx.storage, datetime.now(UTC), dry_run=event.payload.dry_run
    )
    counts = " ".join(f"{name}={r.count}" for name, r in results.items())
    logger.info(
        "cleanup_done trigger=%s dry_run=%s %s duration_ms=%d",
        event.payload.trigger,
        str(event.payload.dry_run).lower(),
        counts,
        (time.monotonic() - started) * 1000,
    )
