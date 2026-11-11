from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.friends.models import FriendRequestStatus
from app.modules.users.schemas import UserBrief, UserId


class Friend(UserBrief):
    # 成为好友的时间。
    friend_since: UtcDatetime
    # 是否在线（有实时连接）；之后的变化经 presence.changed 推送（P1-04 2.12 节）。
    online: bool = False


class FriendRequestOut(ApiModel):
    id: UUID
    requester: UserBrief
    addressee: UserBrief
    message: str
    status: FriendRequestStatus
    created_at: UtcDatetime
    handled_at: UtcDatetime | None


class FriendAcceptedEvent(ApiModel):
    """friend.request.accepted 的载荷：friend 是从申请人角度看的新好友。"""

    request: FriendRequestOut
    friend: Friend


class SendFriendRequest(ApiModel):
    to_user_id: UserId = Field(description="对方的用户 ID；不能是自己")
    message: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = Field(
        default="", description="验证消息，去除首尾空白后最多 200 个字符"
    )


class HandleFriendRequest(ApiModel):
    status: Literal["accepted", "rejected"]


class PendingCount(ApiModel):
    count: int
