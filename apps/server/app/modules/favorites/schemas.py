from typing import Annotated
from uuid import UUID

from pydantic import Field, StringConstraints, ValidationInfo, field_validator

from app.core.schemas import ApiModel, UtcDatetime

TAG_NAME_MAX = 20

TagName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAG_NAME_MAX)
]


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
    """创建收藏的请求体"""

    message_id: UUID = Field(description="消息id")
    title: str = Field(description="收藏的标题")
    tag_id: UUID | None = Field(default=None, description="标签 ID")


Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class ReqFavorite(ApiModel):
    """查询收藏的请求体"""

    tag_id: UUID | None = Field(default=None, description="标签 ID")
    title: Title | None = Field(default=None, description="收藏的标题")
    created_start: UtcDatetime | None = Field(default=None, description="收藏的起始时间")
    created_end: UtcDatetime | None = Field(default=None, description="收藏的结束")

    @field_validator("created_end")
    @classmethod
    def not_before_start(cls, v, info: ValidationInfo):
        start = info.data.get("created_start")
        if v is not None and start is not None and v < start:
            raise ValueError("结束时间不能早于开始时间")
        return v


class FavoriteOut(ApiModel):
    id: UUID
    message_id: UUID
    title: str
    value: str
    snapshot: str
    type: str
    tag_id: UUID | None = Field(default=None, validation_alias="favorite_tag_id")
    created_at: UtcDatetime = Field(validation_alias="create_at")
