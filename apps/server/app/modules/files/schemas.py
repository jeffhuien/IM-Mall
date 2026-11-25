import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.conversations.schemas import ConversationId
from app.modules.files.models import FilePurpose

FILE_NAME_MAX = 255
# 控制字符、格式字符（含 U+202E 等方向控制符，能把 exe 伪装成 jpg 显示）、行段分隔符。
_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Zl", "Zp"})


def _clean_file_name(value: str) -> str:
    """只保留最后一段路径（部分浏览器会带上 C:\\fakepath\\），去掉不可见字符与首尾空白。

    文件名只用于显示和下载时的 Content-Disposition，从不用于对象名。
    """
    name = value.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if unicodedata.category(ch) not in _FORBIDDEN_CATEGORIES)
    name = name.strip()
    if not name:
        raise PydanticCustomError("file_name_empty", "文件名不能为空")
    if len(name) > FILE_NAME_MAX:
        raise PydanticCustomError("file_name_too_long", "文件名最多 255 个字符")
    return name


FileName = Annotated[str, AfterValidator(_clean_file_name)]
ContentType = Annotated[
    str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=100)
]


class CreateUploadRequest(ApiModel):
    purpose: FilePurpose = Field(description="image 图片消息；file 文件消息；avatar 头像")
    conversation_id: ConversationId | None = Field(
        default=None, description="image、file 必填，且当前用户能在该会话发言；avatar 不得传"
    )
    file_name: FileName = Field(description="原始文件名，去掉路径与控制字符后 1～255 个字符")
    content_type: ContentType = Field(
        default="",
        description="image：image/jpeg、image/png、image/webp、image/gif；avatar 同上但不含 gif；"
        "file 忽略此值，固定按 application/octet-stream 存储",
    )
    size: int = Field(gt=0, description="字节数：image ≤ 10 MB，file ≤ 20 MB，avatar ≤ 2 MB")


class UploadForm(ApiModel):
    method: Literal["PUT"] = Field(default="PUT", description="固定为 PUT")
    url: str = Field(description="预签名的上传地址（对象存储），已限定对象名、类型和大小")
    # 键名是 HTTP 头名，原样发送，不做 camelCase 转换。
    headers: dict[str, str] = Field(
        description="上传请求必须原样带上的请求头（Content-Type）；请求体就是文件内容"
    )


class CreateUploadResponse(ApiModel):
    file_id: UUID = Field(description="发消息（message.send）或设置头像时引用")
    upload: UploadForm
    expires_at: UtcDatetime = Field(
        description="上传凭证的过期时间；过期前上传失败可以用同一表单重试"
    )


class FileOut(ApiModel):
    """消息里引用的文件（docs/design/P2-01 5.3 节）。"""

    id: UUID
    name: str = Field(description="原始文件名，只用于显示和下载")
    size: int
    content_type: str = Field(description="图片为实际类型；文件消息固定为 application/octet-stream")
    width: int | None = Field(description="图片宽度（像素），文件消息为 null")
    height: int | None
    url: str | None = Field(
        description="预签名下载地址：图片内联显示，文件以附件方式下载；文件存储未开启时为 null"
    )
    url_expires_at: UtcDatetime | None = Field(
        description="url 的过期时间；过期或加载失败时调用 GET /files/{fileId}/url 重新获取"
    )
    thumbnail_url: str | None = Field(
        description="缩略图地址（长边 400 像素的 WebP，docs/design/P3-02），与 url 同时过期；"
        "没有缩略图（文件、GIF、未生成）时为 null，显示 url"
    )


class FileUrl(ApiModel):
    url: str
    expires_at: UtcDatetime
    thumbnail_url: str | None = Field(description="缩略图地址，与 url 同时过期；没有时为 null")
