from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, status

from app.api.deps import AUTH_ERRORS, CurrentUserDep, RateLimiterDep, SessionDep, StorageDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, error_responses
from app.modules.files import service
from app.modules.files.schemas import CreateUploadRequest, CreateUploadResponse, FileUrl

router = APIRouter(tags=["files"])


@router.post(
    "/uploads",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(
        *AUTH_ERRORS,
        ErrorCode.FORBIDDEN,
        ErrorCode.NOT_FOUND,
        ErrorCode.VALIDATION_FAILED,
        ErrorCode.TOO_MANY_REQUESTS,
        ErrorCode.SERVICE_UNAVAILABLE,
    ),
)
async def create_upload(
    body: CreateUploadRequest,
    user: CurrentUserDep,
    db: SessionDep,
    limiter: RateLimiterDep,
    storage: StorageDep,
) -> ApiResponse[CreateUploadResponse]:
    """申请上传：返回直传 MinIO 的预签名表单，文件内容不经过本接口（docs/design/P2-01 5.1 节）。

    使用方法：
    1. 调用本接口，得到 `fileId`、`upload.url`、`upload.fields`。
    2. 浏览器向 `upload.url` 发送 `multipart/form-data` 的 POST：先按原样加入 `upload.fields`
       中的每个字段，**最后**加入文件字段 `file`。成功时 MinIO 返回 204。
    3. 发送消息（`message.send` 带 `fileId`）或设置头像（`PATCH /users/me` 带 `avatarFileId`）。

    上传的 Content-Type、大小和对象名都由凭证限定，不符合时 MinIO 拒绝写入。
    凭证在 `expiresAt` 过期；之前上传失败可以用同一表单重试，过期后重新申请。
    """
    result = await service.create_upload(db, limiter, storage, user, body, datetime.now(UTC))
    return ApiResponse.ok(result)


@router.get(
    "/files/{fileId}/url",
    responses=error_responses(
        *AUTH_ERRORS,
        ErrorCode.NOT_FOUND,
        ErrorCode.VALIDATION_FAILED,
        ErrorCode.SERVICE_UNAVAILABLE,
    ),
)
async def get_file_url(
    file_id: Annotated[UUID, Path(alias="fileId")],
    user: CurrentUserDep,
    db: SessionDep,
    storage: StorageDep,
) -> ApiResponse[FileUrl]:
    """重新获取消息中图片/文件的下载地址（docs/design/P2-01 5.4 节）。

    消息里的 `file.url` 过期或加载失败时调用一次。只对已发送的图片/文件有效，
    且当前用户必须是所属会话的成员，否则返回 404000（不区分原因）。
    """
    return ApiResponse.ok(
        await service.get_download_url(db, storage, user.id, file_id, datetime.now(UTC))
    )
