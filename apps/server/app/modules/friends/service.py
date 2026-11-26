"""好友申请、好友关系与好友事件（docs/design/P1-03 第 2 节）。

加锁规则（2.6 节）：任何修改好友关系或好友申请的操作，先用一条语句按 id 顺序锁定双方的 users 行；
同一对用户、以及涉及同一用户的不同好友对因此串行执行，好友上限和发送频率的计数准确。
加锁之后的读取一律用加锁读（FOR UPDATE / FOR SHARE）：可重复读隔离级别下，事务中先前的普通查询
（如解析当前用户）已经建立了快照，之后的普通查询看不到等锁期间其他事务提交的修改。
"""

import logging
import math
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import CursorData
from app.modules.friends.models import (
    FriendRequest,
    FriendRequestStatus,
    Friendship,
    pending_pair,
)
from app.modules.friends.schemas import Friend, FriendAcceptedEvent, FriendRequestOut
from app.modules.realtime.presence import Presence
from app.modules.realtime.publisher import RealtimePublisher, publish
from app.modules.users.models import User
from app.modules.users.schemas import Relation, UserBrief

logger = logging.getLogger("im_mall.friends")

MAX_FRIENDS = 500
DAILY_REQUEST_LIMIT = 50
REQUEST_WINDOW = timedelta(hours=24)

EVENT_REQUEST_CREATED = "friend.request.created"
EVENT_REQUEST_ACCEPTED = "friend.request.accepted"

Direction = Literal["received", "sent"]


# ---- 输出结构 ----


def _brief(user: User) -> UserBrief:
    return UserBrief(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        avatar_file_id=user.avatar_file_id,
    )


def _friend(user: User, since: datetime, *, online: bool = False) -> Friend:
    return Friend(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        avatar_file_id=user.avatar_file_id,
        friend_since=since,
        online=online,
    )


def _request_out(row: FriendRequest, requester: User, addressee: User) -> FriendRequestOut:
    return FriendRequestOut(
        id=row.id,
        requester=_brief(requester),
        addressee=_brief(addressee),
        message=row.message,
        status=row.status,
        created_at=row.created_at,
        handled_at=row.handled_at,
    )


def _event_data(model: BaseModel) -> dict[str, Any]:
    # 与 REST 返回的结构一致，前端复用同一套类型。
    return model.model_dump(mode="json", by_alias=True)


# ---- 加锁与加锁读 ----


async def _lock_pair(db: AsyncSession, a: UUID, b: UUID) -> dict[UUID, User]:
    """锁定双方的 users 行，返回存在的那些。按 id 排序加锁，两个方向的请求不会死锁。"""
    users = await db.scalars(
        select(User)
        .where(User.id.in_((a, b)))
        .order_by(User.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return {user.id: user for user in users}


async def _friendship_exists(db: AsyncSession, user_id: UUID, friend_id: UUID) -> bool:
    found = await db.scalar(
        select(Friendship.user_id)
        .where(Friendship.user_id == user_id, Friendship.friend_id == friend_id)
        .with_for_update(read=True)
    )
    return found is not None


async def _pending_between(db: AsyncSession, a: UUID, b: UUID) -> FriendRequest | None:
    """两个方向中待处理的那条申请（至多一条），按唯一索引 pending_pair 查找。"""
    return await db.scalar(
        select(FriendRequest)
        .where(FriendRequest.pending_pair == pending_pair(a, b))
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _friend_count(db: AsyncSession, user_id: UUID) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(Friendship)
        .where(Friendship.user_id == user_id)
        .with_for_update(read=True)
    )
    return count or 0


async def _rate_wait_seconds(db: AsyncSession, user_id: UUID, now: datetime) -> float:
    """窗口内已发出 DAILY_REQUEST_LIMIT 条时，返回最早那条移出窗口还需的秒数；否则返回 0。

    被拒绝的、自动通过的申请都计入。
    """
    oldest = await db.scalar(
        select(FriendRequest.created_at)
        .where(
            FriendRequest.requester_id == user_id,
            FriendRequest.created_at > now - REQUEST_WINDOW,
        )
        .order_by(FriendRequest.created_at.desc())
        .offset(DAILY_REQUEST_LIMIT - 1)
        .limit(1)
        .with_for_update(read=True)
    )
    return 0 if oldest is None else (oldest + REQUEST_WINDOW - now).total_seconds()


async def _limit_error(db: AsyncSession, me: UUID, other: UUID) -> AppError | None:
    """双方好友数都少于上限时返回 None。"""
    if await _friend_count(db, me) >= MAX_FRIENDS:
        return AppError(ErrorCode.CONFLICT, f"好友数量已达上限（{MAX_FRIENDS}）")
    if await _friend_count(db, other) >= MAX_FRIENDS:
        return AppError(ErrorCode.CONFLICT, "对方好友数量已达上限")
    return None


def _befriend(db: AsyncSession, a: UUID, b: UUID, now: datetime) -> None:
    # P1 的一致性规则（3.1 节）：两行同时写入、同时删除，都在双方锁之内的同一事务里。
    db.add_all(
        [
            Friendship(user_id=a, friend_id=b, created_at=now),
            Friendship(user_id=b, friend_id=a, created_at=now),
        ]
    )


async def _commit(db: AsyncSession) -> None:
    """正常流程下锁已保证不会触发主键与 pending_pair 唯一约束；万一触发，按 409 返回而不是 500。"""
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise AppError(ErrorCode.CONFLICT, "操作冲突，请刷新后重试") from None


# ---- 写操作 ----


def _rejected(me: UUID, other: UUID, reason: str, error: AppError) -> AppError:
    logger.info(
        "friend_request_rejected requester_id=%s addressee_id=%s reason=%s", me, other, reason
    )
    return error


async def send_request(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: User,
    to_user_id: UUID,
    message: str,
    now: datetime,
) -> FriendRequestOut:
    """发送好友申请（2.3 节）。对方已向自己申请时直接成为好友，返回的申请 status 为 accepted。"""
    if to_user_id == me.id:
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "toUserId", "msg": "不能添加自己为好友"}]},
        )

    users = await _lock_pair(db, me.id, to_user_id)
    me = users[me.id]
    other = users.get(to_user_id)
    # 不能加 AI 助手为好友：按用户不存在处理（P3-06 第 2 节）。
    if other is None or not other.is_active or other.is_bot:
        raise _rejected(
            me.id, to_user_id, "user_not_found", AppError(ErrorCode.NOT_FOUND, "用户不存在")
        )
    if await _friendship_exists(db, me.id, other.id):
        raise _rejected(
            me.id, other.id, "already_friends", AppError(ErrorCode.CONFLICT, "你们已经是好友")
        )

    pending = await _pending_between(db, me.id, other.id)
    if pending is not None and pending.requester_id == me.id:
        raise _rejected(
            me.id,
            other.id,
            "pending_exists",
            AppError(ErrorCode.CONFLICT, "已发送过申请，等待对方处理"),
        )
    if pending is not None:
        # 本质上是同意对方的申请，排在频率检查之前，不被“发出太多申请”挡住。
        return await _accept_mutual(db, realtime, me, other, pending, message, now)

    wait = await _rate_wait_seconds(db, me.id, now)
    if wait > 0:
        retry_after = max(1, math.ceil(wait))
        raise _rejected(
            me.id,
            other.id,
            "rate_limited",
            AppError(
                ErrorCode.TOO_MANY_REQUESTS,
                "今天发出的好友申请过多，请稍后再试",
                data={"retryAfter": retry_after},
                headers={"Retry-After": str(retry_after)},
            ),
        )
    if (error := await _limit_error(db, me.id, other.id)) is not None:
        raise _rejected(me.id, other.id, "friend_limit", error)

    row = FriendRequest(
        requester_id=me.id,
        addressee_id=other.id,
        message=message,
        status=FriendRequestStatus.PENDING,
        created_at=now,
        handled_at=None,
    )
    db.add(row)
    await _commit(db)
    logger.info(
        "friend_request_sent request_id=%s requester_id=%s addressee_id=%s auto_accepted=false",
        row.id,
        me.id,
        other.id,
    )
    result = _request_out(row, me, other)
    await publish(realtime, other.id, EVENT_REQUEST_CREATED, _event_data(result))
    return result


async def _accept_mutual(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: User,
    other: User,
    theirs: FriendRequest,
    message: str,
    now: datetime,
) -> FriendRequestOut:
    """互相申请：对方的申请改为 accepted，自己这条直接以 accepted 插入，同时成为好友。"""
    if (error := await _limit_error(db, me.id, other.id)) is not None:
        raise _rejected(me.id, other.id, "friend_limit", error)

    theirs.status = FriendRequestStatus.ACCEPTED
    theirs.handled_at = now
    mine = FriendRequest(
        requester_id=me.id,
        addressee_id=other.id,
        message=message,
        status=FriendRequestStatus.ACCEPTED,
        created_at=now,
        handled_at=now,
    )
    db.add(mine)
    _befriend(db, me.id, other.id, now)
    await _commit(db)
    logger.info(
        "friend_request_sent request_id=%s requester_id=%s addressee_id=%s auto_accepted=true",
        mine.id,
        me.id,
        other.id,
    )
    # 对方的申请被通过了：从对方角度看，新好友是当前用户。当前用户正在使用应用，按在线处理。
    event = FriendAcceptedEvent(
        request=_request_out(theirs, other, me), friend=_friend(me, now, online=True)
    )
    await publish(realtime, other.id, EVENT_REQUEST_ACCEPTED, _event_data(event))
    return _request_out(mine, me, other)


async def handle_request(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: User,
    request_id: UUID,
    status: FriendRequestStatus,
    now: datetime,
) -> FriendRequestOut:
    """接收方同意或拒绝一条待处理申请（2.4 节）。"""
    not_found = AppError(ErrorCode.NOT_FOUND, "申请不存在")
    # 无锁查出双方，才知道要锁哪两行。不区分“不存在”和“不是接收方”，不暴露别人的申请。
    parties = (
        await db.execute(
            select(FriendRequest.requester_id, FriendRequest.addressee_id).where(
                FriendRequest.id == request_id
            )
        )
    ).first()
    if parties is None or parties.addressee_id != me.id:
        raise not_found

    users = await _lock_pair(db, parties.requester_id, me.id)
    me, requester = users[me.id], users[parties.requester_id]
    row = await db.scalar(
        select(FriendRequest)
        .where(FriendRequest.id == request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise not_found
    if row.status != FriendRequestStatus.PENDING:
        raise AppError(ErrorCode.CONFLICT, "该申请已处理")

    if status == FriendRequestStatus.ACCEPTED:
        if (error := await _limit_error(db, me.id, requester.id)) is not None:
            raise error
        _befriend(db, me.id, requester.id, now)
    row.status = status
    row.handled_at = now
    await _commit(db)
    logger.info("friend_request_handled request_id=%s status=%s", row.id, status.value)

    result = _request_out(row, requester, me)
    # 拒绝不通知申请人（PRD 3.4），申请人在“发出的”列表中看到状态。
    if status == FriendRequestStatus.ACCEPTED:
        # 同意的一方正在使用应用，按在线处理。
        event = FriendAcceptedEvent(request=result, friend=_friend(me, now, online=True))
        await publish(realtime, requester.id, EVENT_REQUEST_ACCEPTED, _event_data(event))
    return result


async def remove_friend(db: AsyncSession, me: User, friend_id: UUID) -> None:
    """删除双向两行好友关系。本来就不是好友时同样成功（DELETE 幂等），不通知对方。"""
    await _lock_pair(db, me.id, friend_id)
    result = await db.execute(
        delete(Friendship).where(
            or_(
                and_(Friendship.user_id == me.id, Friendship.friend_id == friend_id),
                and_(Friendship.user_id == friend_id, Friendship.friend_id == me.id),
            )
        )
    )
    await db.commit()
    existed = result.rowcount > 0  # type: ignore[attr-defined]
    logger.info(
        "friend_removed user_id=%s friend_id=%s existed=%s",
        me.id,
        friend_id,
        str(existed).lower(),
    )


# ---- 读操作 ----


async def list_friends(db: AsyncSession, presence: Presence, me: UUID) -> list[Friend]:
    """只列出 user_id 为自己的行，按昵称、id 排序。昵称实时读取 users 表，在线状态读 Redis。"""
    rows = (
        await db.execute(
            select(User, Friendship.created_at)
            .join(Friendship, Friendship.friend_id == User.id)
            .where(Friendship.user_id == me)
            .order_by(User.display_name, User.id)
        )
    ).all()
    online = await presence.online_among([user.id for user, _ in rows])
    return [_friend(user, since, online=user.id in online) for user, since in rows]


async def friend_ids(db: AsyncSession, me: UUID) -> list[UUID]:
    """全部好友的 ID，用于推送在线状态的变化。"""
    return list(await db.scalars(select(Friendship.friend_id).where(Friendship.user_id == me)))


async def list_requests(
    db: AsyncSession, me: UUID, direction: Direction, cursor: UUID | None, limit: int
) -> CursorData[FriendRequestOut]:
    """按 id 倒序（最新的在前），包含所有状态；游标是上一页最后一条的 id。"""
    requester = aliased(User)
    addressee = aliased(User)
    owner = FriendRequest.addressee_id if direction == "received" else FriendRequest.requester_id
    query = (
        select(FriendRequest, requester, addressee)
        .join(requester, requester.id == FriendRequest.requester_id)
        .join(addressee, addressee.id == FriendRequest.addressee_id)
        .where(owner == me)
        .order_by(FriendRequest.id.desc())
        .limit(limit + 1)
    )
    if cursor is not None:
        query = query.where(FriendRequest.id < cursor)
    rows = (await db.execute(query)).all()
    has_more = len(rows) > limit
    rows = rows[:limit]
    return CursorData(
        rows=[_request_out(*row) for row in rows],
        next_cursor=str(rows[-1][0].id) if has_more else None,
        has_more=has_more,
    )


async def pending_count(db: AsyncSession, me: UUID) -> int:
    """收到的待处理申请数。"""
    count = await db.scalar(
        select(func.count())
        .select_from(FriendRequest)
        .where(
            FriendRequest.addressee_id == me,
            FriendRequest.status == FriendRequestStatus.PENDING,
        )
    )
    return count or 0


async def relations_with(
    db: AsyncSession, me: UUID, user_ids: Sequence[UUID]
) -> dict[UUID, tuple[Relation, UUID | None]]:
    """当前用户与每个对方的关系（2.1 节），以及对方发来的待处理申请 ID（仅 request_received）。"""
    result: dict[UUID, tuple[Relation, UUID | None]] = {uid: ("none", None) for uid in user_ids}
    if not user_ids:
        return result
    pending = await db.execute(
        select(FriendRequest.id, FriendRequest.requester_id, FriendRequest.addressee_id).where(
            FriendRequest.status == FriendRequestStatus.PENDING,
            or_(
                and_(FriendRequest.requester_id == me, FriendRequest.addressee_id.in_(user_ids)),
                and_(FriendRequest.addressee_id == me, FriendRequest.requester_id.in_(user_ids)),
            ),
        )
    )
    for row in pending:
        if row.requester_id == me:
            result[row.addressee_id] = ("request_sent", None)
        else:
            result[row.requester_id] = ("request_received", row.id)
    friends = await db.scalars(
        select(Friendship.friend_id).where(
            Friendship.user_id == me, Friendship.friend_id.in_(user_ids)
        )
    )
    for friend_id in friends:
        result[friend_id] = ("friend", None)
    return result


async def are_friends(db: AsyncSession, user_a: UUID, user_b: UUID, *, lock: bool = False) -> bool:
    """查 (user_a, user_b) 这一行是否存在。P1 中两个方向同时存在或同时不存在（3.1 节）。

    lock=True 时加共享锁（FOR SHARE）：P1-04 创建私聊、在私聊中发消息时使用，与删除好友的排他锁
    互斥，保证“删除好友成功之后不会再有消息写进私聊”（P1-04 2.5 节）。
    """
    query = select(Friendship.user_id).where(
        Friendship.user_id == user_a, Friendship.friend_id == user_b
    )
    if lock:
        query = query.with_for_update(read=True)
    return await db.scalar(query) is not None
