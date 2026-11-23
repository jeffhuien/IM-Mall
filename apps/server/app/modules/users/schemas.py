import unicodedata
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, Field, computed_field
from pydantic_core import PydanticCustomError

from app.core.config import get_settings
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


def avatar_url(file_id: UUID | None) -> str | None:
    """头像在公开读前缀 avatars/ 下，地址直接拼出，不需要签名（docs/design/P2-01 第 2、3.3 节）。

    对象名是随机的文件 ID，换头像会生成新地址，浏览器可以长期缓存。存储未开启时返回 None。
    """
    settings = get_settings()
    if file_id is None or not settings.storage_enabled or settings.storage_public_url is None:
        return None
    return f"{settings.storage_public_url}/{settings.storage_bucket}/avatars/{file_id}"


class AvatarMixin(ApiModel):
    """带头像的用户结构：从 users.avatar_file_id 读入，响应里只出现拼好的 avatarUrl。"""

    avatar_file_id: UUID | None = Field(default=None, exclude=True)

    @computed_field(description="头像地址；未设置头像时为 null，显示首字母头像")
    @property
    def avatar_url(self) -> str | None:
        return avatar_url(self.avatar_file_id)


class CurrentUser(AvatarMixin):
    id: UUID
    username: str
    display_name: str
    # 演示账号没有邮箱。
    email: str | None


class UserBrief(AvatarMixin):
    """展示其他用户时的公开字段：不含邮箱、状态和注册时间。"""

    id: UUID
    username: str
    display_name: str


class UserSearchResult(UserBrief):
    relation: Relation
    # relation 为 request_received 时是对方发来的待处理申请 ID，可直接用于同意；否则为 null。
    pending_request_id: UUID | None


class UpdateProfileRequest(ApiModel):
    """只修改传入的字段；至少传一个。"""

    display_name: DisplayName | None = Field(
        default=None, description="去除首尾空白后 1～32 个字符，可以重名"
    )
    avatar_file_id: UUID | None = Field(
        default=None,
        description="头像：POST /uploads（purpose 为 avatar）申请并已上传的文件 ID；null 删除头像",
    )
