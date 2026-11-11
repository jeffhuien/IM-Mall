import unicodedata
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, Field
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel

DISPLAY_NAME_MAX = 32
# 控制字符与行、段分隔符：会破坏列表排版，也可能被用来伪造多行内容。
_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Zl", "Zp"})


def has_line_breaking_chars(value: str) -> bool:
    """是否含控制字符或行、段分隔符。昵称、群名称等单行名称共用。"""
    return any(unicodedata.category(char) in _FORBIDDEN_CATEGORIES for char in value)


def _check_display_name(value: str) -> str:
    value = value.strip()
    # 按 Unicode 码点计数，与 MySQL VARCHAR 的字符数一致；表情符号算一个字符。
    if not 1 <= len(value) <= DISPLAY_NAME_MAX:
        raise PydanticCustomError("display_name_length", "昵称为 1～32 个字符")
    if has_line_breaking_chars(value):
        raise PydanticCustomError("display_name_control", "昵称不能包含换行等控制字符")
    return value


DisplayName = Annotated[str, AfterValidator(_check_display_name)]


def _parse_user_id(value: Any) -> Any:
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except TypeError, ValueError, AttributeError:
        raise PydanticCustomError("user_id_format", "用户 ID 格式不正确") from None


# 请求体中的用户 ID：格式错误时提示“用户 ID 格式不正确”，而不是通用的“ID 格式不正确”。
UserId = Annotated[UUID, BeforeValidator(_parse_user_id)]

# 双方关系（docs/design/P1-03 2.1 节），四种取值互斥。
Relation = Literal["none", "friend", "request_sent", "request_received"]


class CurrentUser(ApiModel):
    id: UUID
    username: str
    display_name: str
    # 演示账号没有邮箱。
    email: str | None


class UserBrief(ApiModel):
    """展示其他用户时的公开字段：不含邮箱、状态和注册时间。"""

    id: UUID
    username: str
    display_name: str


class UserSearchResult(UserBrief):
    relation: Relation
    # relation 为 request_received 时是对方发来的待处理申请 ID，可直接用于同意；否则为 null。
    pending_request_id: UUID | None


class UpdateProfileRequest(ApiModel):
    display_name: DisplayName = Field(description="去除首尾空白后 1～32 个字符，可以重名")
