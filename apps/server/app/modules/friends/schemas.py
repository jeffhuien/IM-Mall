from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BeforeValidator, Field, StringConstraints
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.friends.models import FriendRequestStatus
from app.modules.users.schemas import UserBrief


def _parse_user_id(value: Any) -> Any:
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except TypeError, ValueError, AttributeError:
        raise PydanticCustomError("user_id_format", "用户 ID 格式不正确") from None


class Friend(UserBrief):
    # 成为好友的时间。
    friend_since: UtcDatetime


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
    to_user_id: Annotated[UUID, BeforeValidator(_parse_user_id)] = Field(
        description="对方的用户 ID；不能是自己"
    )
    message: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = Field(
        default="", description="验证消息，去除首尾空白后最多 200 个字符"
    )


class HandleFriendRequest(ApiModel):
    status: Literal["accepted", "rejected"]


class PendingCount(ApiModel):
    count: int
