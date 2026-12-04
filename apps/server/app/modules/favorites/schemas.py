from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    Field,
    StringConstraints,
    ValidationInfo,
    field_validator,
)

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.favorites.models import FavoriteType
from app.modules.files.schemas import FileOut

TAG_NAME_MAX = 20
NOTE_TITLE_MAX = 40
NOTE_CONTENT_MAX = 2000
# 批量操作一次最多的收藏数。
BATCH_MAX = 100

TagName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAG_NAME_MAX)
]
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NOTE_TITLE_MAX)
]


def _note_content(value: str) -> str:
    """与消息正文一致：换行统一为 \\n，去除首尾空白后 1～2000 个字符，转发时不用截断。"""
    value = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not value:
        raise ValueError("正文不能为空")
    if len(value) > NOTE_CONTENT_MAX:
        raise ValueError(f"正文最多 {NOTE_CONTENT_MAX} 个字符")
    return value


NoteContent = Annotated[str, AfterValidator(_note_content)]
FavoriteIds = Annotated[list[UUID], Field(min_length=1, max_length=BATCH_MAX)]


### 标签表


class CreateFavoriteTag(ApiModel):
    name: TagName = Field(
        description="标签名，去除首尾空白后 1～20 个字符；同一用户内不区分大小写唯一"
    )


class FavoriteTagOut(ApiModel):
    id: UUID
    name: str
    # 表里的列名是 create_at，对外仍叫 createdAt，与其他接口一致。
    created_at: UtcDatetime = Field(validation_alias="create_at")


### 收藏表


class CreateFavorite(ApiModel):
    """收藏一条消息：文字、图片、文件（AI 助手的确认卡片不能收藏）。"""

    message_id: UUID = Field(description="消息 ID")
    tag_id: UUID | None = Field(default=None, description="标签 ID，须是自己的标签")


class CreateNote(ApiModel):
    """新建笔记。"""

    title: Title | None = Field(
        default=None, description="标题，1～40 个字符；不填时取正文第一行去掉列表符号后的前 40 字"
    )
    content: NoteContent = Field(description="正文，去除首尾空白后 1～2000 个字符")
    tag_id: UUID | None = Field(default=None, description="标签 ID，须是自己的标签")


class UpdateNote(ApiModel):
    """编辑笔记的标题与正文（只有笔记可以编辑）。"""

    title: Title | None = Field(default=None, description="不填时取正文第一行")
    content: NoteContent


class SetFavoriteTag(ApiModel):
    """批量设置标签：覆盖这些收藏原有的标签。"""

    ids: FavoriteIds = Field(description="收藏 ID，1～100 个；不是自己的忽略")
    tag_id: UUID | None = Field(description="标签 ID；null 表示清除标签")


class FavoriteIdsBody(ApiModel):
    ids: FavoriteIds = Field(description="收藏 ID，1～100 个；不是自己的忽略")


class AffectedCount(ApiModel):
    count: int = Field(description="实际处理的收藏数")


class ReqFavorite(ApiModel):
    """收藏列表的筛选条件（查询参数）。"""

    type: FavoriteType | None = Field(default=None, description="按类型筛选")
    tag_id: UUID | None = Field(default=None, description="按标签筛选")
    q: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
        | None
    ) = Field(
        default=None,
        description="关键词：匹配标题、正文、来源、标签名，不区分大小写；已撤回的不匹配正文",
    )
    sort: Literal["saved", "used"] = Field(
        default="saved", description="saved 最近收藏；used 最近使用"
    )
    title: Title | None = Field(default=None, description="标题包含的文字")
    created_start: UtcDatetime | None = Field(default=None, description="收藏的起始时间（含）")
    created_end: UtcDatetime | None = Field(default=None, description="收藏的结束时间（含）")

    @field_validator("created_end")
    @classmethod
    def not_before_start(cls, v, info: ValidationInfo):
        start = info.data.get("created_start")
        if v is not None and start is not None and v < start:
            raise ValueError("结束时间不能早于开始时间")
        return v


class FavoriteOut(ApiModel):
    id: UUID
    type: FavoriteType
    title: str
    content: str | None = Field(
        description="文字为正文、链接为网址、笔记为正文；图片、文件为空串；原消息已撤回时为 null"
    )
    source: str = Field(description="来源：收藏时的“会话名 · 发送者”；笔记为“我的笔记”")
    message_id: UUID | None = Field(description="原消息 ID；笔记为 null")
    tag: FavoriteTagOut | None
    file: FileOut | None = Field(
        description="图片、文件收藏的文件，地址只签给收藏者本人；原消息已撤回时为 null"
    )
    recalled: bool = Field(description="原消息已撤回：只显示“原消息已撤回”，只能删除、改标签")
    created_at: UtcDatetime
    used_at: UtcDatetime


class TypeCount(ApiModel):
    type: FavoriteType
    count: int


class TagCount(ApiModel):
    id: UUID
    name: str
    count: int


class FavoriteSummary(ApiModel):
    total: int
    types: list[TypeCount] = Field(description="各类型的收藏数，没有的类型不列出")
    tags: list[TagCount] = Field(description="自己的全部标签及使用数，按创建顺序")
    used_bytes: int = Field(description="已用容量：图片、文件的大小之和")
    quota_bytes: int = Field(description="容量上限")
    count_limit: int = Field(description="收藏条数上限")
