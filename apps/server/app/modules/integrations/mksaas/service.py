"""用户表同步的业务逻辑（docs/design/P1-05-MKSaas用户同步.md）。

主站是用户表的唯一事实来源：
- 注册、改昵称、停用等事件在同一个数据库事务里把 mall_user_links 置为 pending；
- 后台任务周期性推送待同步记录，失败按指数退避重试；
- 全量对账命令重新推送全部用户，并列出只存在于商城的账号（只报告，不删除）。
请求路径上不做 HTTP 调用，商城不可用不影响主站注册和改昵称。
"""

import logging
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.integrations.mksaas.client import MallClient, MallSyncError
from app.modules.integrations.mksaas.models import MallSyncState, MallUserLink
from app.modules.integrations.mksaas.schemas import (
    MallRemoteUser,
    MallSyncItemResult,
    MallUserPayload,
)
from app.modules.users.models import User, UserStatus

logger = logging.getLogger("im_mall.integrations.mksaas")

# 商城认为这条记录已经与主站一致的处理结果。
SUCCESS_ACTIONS = frozenset({"created", "updated", "linked", "unchanged"})
MAX_ERROR_LENGTH = 500


def mall_email(user: User, settings: Settings) -> str:
    """商城要求邮箱非空；演示账号没有真实邮箱，用保留域名合成一个不会被投递的地址。"""
    if user.email:
        return user.email.lower()
    return f"{user.username}@{settings.mall_demo_email_domain}"


def build_payload(user: User, settings: Settings) -> MallUserPayload:
    return MallUserPayload(
        external_id=str(user.id),
        email=mall_email(user, settings),
        # 只有注册用户才有主站验证过的真实邮箱；演示账号的合成地址不算已验证。
        email_verified=user.email is not None,
        display_name=user.display_name,
        status="active" if user.status == UserStatus.ACTIVE else "disabled",
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


async def mark_dirty(db: AsyncSession, user_ids: Iterable[UUID], now: datetime) -> None:
    """在用户变更的同一事务里登记待同步。

    已有映射时只重置状态和重试计数，保留已关联的商城用户 ID；重复登记是幂等的。
    """
    user_ids = list(user_ids)
    if not user_ids:
        return
    statement = mysql_insert(MallUserLink).values(
        [
            {
                "user_id": user_id,
                "state": MallSyncState.PENDING.value,
                "attempts": 0,
                "last_error": None,
                "next_attempt_at": now,
                "updated_at": now,
            }
            for user_id in user_ids
        ]
    )
    # 用户改昵称后要立即推送，因此清空上次的错误和退避时间。
    await db.execute(
        statement.on_duplicate_key_update(
            state=MallSyncState.PENDING.value,
            attempts=0,
            last_error=None,
            next_attempt_at=now,
            updated_at=now,
        )
    )


@dataclass
class FlushResult:
    claimed: int = 0
    synced: int = 0
    failed: int = 0


@dataclass
class PushResult:
    pushed: int = 0
    synced: int = 0
    failed: int = 0
    # 商城逐条返回的处理结果，供命令行输出。
    outcomes: list[tuple[str, MallSyncItemResult | None]] = field(default_factory=list)


def _retry_delay(attempts: int, settings: Settings) -> timedelta:
    seconds = min(
        settings.mall_sync_retry_base_seconds * 2 ** max(attempts - 1, 0),
        settings.mall_sync_retry_max_seconds,
    )
    return timedelta(seconds=seconds)


def _mark_failed(
    links: Sequence[MallUserLink], reason: str, now: datetime, settings: Settings
) -> None:
    for link in links:
        link.attempts += 1
        link.state = MallSyncState.FAILED
        link.last_error = reason[:MAX_ERROR_LENGTH]
        link.next_attempt_at = now + _retry_delay(link.attempts, settings)


def _mark_synced(link: MallUserLink, user_id: str, email: str, now: datetime) -> None:
    link.state = MallSyncState.SYNCED
    link.mall_user_id = user_id
    link.mall_email = email
    link.attempts = 0
    link.last_error = None
    link.next_attempt_at = None
    link.synced_at = now


def _apply_result(
    link: MallUserLink,
    item: MallSyncItemResult | None,
    email: str,
    now: datetime,
    settings: Settings,
) -> bool:
    """写入一条同步结果，返回是否成功。缺结果、冲突或失败都记为该条失败。"""
    if item is not None and item.action in SUCCESS_ACTIONS and item.user_id:
        _mark_synced(link, item.user_id, email, now)
        return True
    if item is None:
        reason = "no result from mall"
    elif item.action in SUCCESS_ACTIONS and not item.user_id:
        reason = "mall returned no user id"
    else:
        reason = f"{item.action}: {item.error or 'rejected by mall'}"
    _mark_failed([link], reason, now, settings)
    return False


async def flush_pending(
    db: AsyncSession,
    client: MallClient,
    settings: Settings,
    *,
    now: datetime | None = None,
    batch_size: int | None = None,
    max_batches: int = 20,
) -> FlushResult:
    """推送待同步记录。

    每批用 SELECT ... FOR UPDATE SKIP LOCKED 领取，多个 API 进程同时运行也不会重复推送；
    行锁在 HTTP 调用期间保持，单批超时受 MALL_SYNC_TIMEOUT_SECONDS 限制。
    """
    now = now or datetime.now(UTC)
    size = batch_size or settings.mall_sync_batch_size
    result = FlushResult()
    for _ in range(max_batches):
        rows = (
            await db.execute(
                select(MallUserLink, User)
                .join(User, User.id == MallUserLink.user_id)
                .where(
                    MallUserLink.state.in_((MallSyncState.PENDING, MallSyncState.FAILED)),
                    MallUserLink.attempts < settings.mall_sync_max_attempts,
                    or_(
                        MallUserLink.next_attempt_at.is_(None),
                        MallUserLink.next_attempt_at <= now,
                    ),
                )
                .order_by(MallUserLink.updated_at)
                .limit(size)
                .with_for_update(skip_locked=True)
            )
        ).all()
        if not rows:
            break
        links = [row[0] for row in rows]
        payloads = [build_payload(row[1], settings) for row in rows]
        result.claimed += len(links)
        try:
            items = await client.sync_users(payloads)
        except MallSyncError as exc:
            _mark_failed(links, str(exc), now, settings)
            await db.commit()
            result.failed += len(links)
            logger.warning("mall_sync_batch_failed count=%d error=%s", len(links), exc)
            break
        by_external = {item.external_id: item for item in items}
        for link, payload in zip(links, payloads, strict=True):
            if _apply_result(
                link, by_external.get(payload.external_id), payload.email, now, settings
            ):
                result.synced += 1
            else:
                result.failed += 1
        await db.commit()
        if len(rows) < size:
            break
    return result


async def _ensure_link(db: AsyncSession, user_id: UUID, now: datetime) -> MallUserLink:
    link = await db.get(MallUserLink, user_id)
    if link is None:
        # 显式给 state 与 attempts：对象还没 flush，读不到服务端默认值，失败分支要在此基础上 +1。
        link = MallUserLink(
            user_id=user_id,
            state=MallSyncState.PENDING,
            attempts=0,
            created_at=now,
            updated_at=now,
        )
        db.add(link)
    return link


async def push_users(
    db: AsyncSession,
    client: MallClient,
    settings: Settings,
    users: Sequence[User],
    *,
    now: datetime | None = None,
) -> PushResult:
    """全量对账用：不管当前状态，把给定用户全部推送一次。"""
    now = now or datetime.now(UTC)
    result = PushResult()
    size = settings.mall_sync_batch_size
    for start in range(0, len(users), size):
        chunk = users[start : start + size]
        payloads = [build_payload(user, settings) for user in chunk]
        result.pushed += len(chunk)
        try:
            items = await client.sync_users(payloads)
        except MallSyncError as exc:
            links = [await _ensure_link(db, user.id, now) for user in chunk]
            _mark_failed(links, str(exc), now, settings)
            await db.commit()
            result.failed += len(chunk)
            result.outcomes.extend((user.username, None) for user in chunk)
            logger.warning("mall_push_batch_failed count=%d error=%s", len(chunk), exc)
            continue
        by_external = {item.external_id: item for item in items}
        for user, payload in zip(chunk, payloads, strict=True):
            link = await _ensure_link(db, user.id, now)
            item = by_external.get(payload.external_id)
            if _apply_result(link, item, payload.email, now, settings):
                result.synced += 1
            else:
                result.failed += 1
            result.outcomes.append((user.username, item))
        await db.commit()
    return result


@dataclass
class DriftMismatch:
    username: str
    mall_user_id: str
    fields: list[str]


@dataclass
class DriftReport:
    # 只存在于商城、主站没有对应映射的账号；按决策只报告，不修改。
    orphans: list[MallRemoteUser]
    mismatches: list[DriftMismatch]


async def compare_with_mall(
    db: AsyncSession, settings: Settings, remote_users: Sequence[MallRemoteUser]
) -> DriftReport:
    """比对商城返回的用户摘要与主站记录，返回孤立账号与字段不一致。"""
    rows = (
        await db.execute(select(MallUserLink, User).join(User, User.id == MallUserLink.user_id))
    ).all()
    linked = {link.mall_user_id: (link, user) for link, user in rows if link.mall_user_id}
    orphans = [remote for remote in remote_users if remote.id not in linked]
    mismatches = []
    for remote in remote_users:
        entry = linked.get(remote.id)
        if entry is None:
            continue
        _, user = entry
        fields = []
        if remote.name != user.display_name:
            fields.append("displayName")
        if remote.email.lower() != mall_email(user, settings):
            fields.append("email")
        if bool(remote.banned) != (user.status == UserStatus.DISABLED):
            fields.append("banned")
        if fields:
            mismatches.append(DriftMismatch(user.username, remote.id, fields))
    return DriftReport(orphans=orphans, mismatches=mismatches)
