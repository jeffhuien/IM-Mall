from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, status
from fastapi.responses import RedirectResponse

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
    """申请上传：返回直传对象存储的预签名地址，文件内容不经过本接口（docs/design/P2-01 5.1 节）。

    使用方法：
    1. 调用本接口，得到 `fileId`、`upload.url`、`upload.headers`。
    2. 浏览器向 `upload.url` 发送 PUT，带上 `upload.headers` 中的请求头，请求体就是文件内容
       （不是表单）。成功时返回 200。
    3. 发送消息（`message.send` 带 `fileId`）或设置头像（`PATCH /users/me` 带 `avatarFileId`）。

    对象名、Content-Type 和大小（必须等于申请时的 `size`）都写在签名里，不符合时存储端拒绝写入。
    地址在 `expiresAt` 过期；之前上传失败可以用同一地址重试，过期后重新申请。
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


@router.get(
    "/avatars/{fileId}",
    status_code=status.HTTP_302_FOUND,
    response_class=RedirectResponse,
    responses={
        302: {"description": "跳转到头像图片的预签名下载地址"},
        **error_responses(ErrorCode.VALIDATION_FAILED, ErrorCode.SERVICE_UNAVAILABLE),
    },
)
async def get_avatar(
    file_id: Annotated[UUID, Path(alias="fileId")], storage: StorageDep
) -> RedirectResponse:
    """头像图片（docs/design/P2-01 3.3 节）：不需要登录，`<img>` 直接引用用户资料里的 `avatarUrl`。

    302 跳转到 `avatars/{fileId}` 的预签名地址。跳转本身在下载地址至少还有 1 小时有效期的
    时间内可以缓存；对象不存在时由存储端返回 404。
    """
    now = datetime.now(UTC)
    signed = storage.presign_get(f"avatars/{file_id}", now)
    max_age = max(0, int((signed.expires_at - now).total_seconds()) - 3600)
    return RedirectResponse(
        signed.url,
        status_code=status.HTTP_302_FOUND,
        headers={"Cache-Control": f"private, max-age={max_age}"},
    )
