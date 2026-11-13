"""调用商城的用户同步接口（契约见 docs/design/P1-05-MKSaas用户同步.md 第 4 节）。

请求体不加密但整体签名：HMAC-SHA256 覆盖 方法、时间戳、请求 ID 与原始请求体，
商城用同一个密钥校验并拒绝过期请求，因此请求不能被改写，也不能在时间窗之外重放。
密钥只来自配置，任何日志都不记录密钥、签名和用户邮箱。
"""

import hashlib
import hmac
import json
import logging
import time
import uuid
from collections.abc import Callable, Sequence

import httpx

from app.core.config import Settings
from app.modules.integrations.mksaas.schemas import (
    MallRemoteUser,
    MallSyncItemResult,
    MallSyncResponse,
    MallUserListResponse,
    MallUserPayload,
)

logger = logging.getLogger("im_mall.integrations.mksaas")

# 与商城侧保持一致：允许的时钟偏差（秒），超过即拒绝。
MAX_CLOCK_SKEW_SECONDS = 300
SYNC_PATH = "/api/integrations/im-mall/users/sync"
USERS_PATH = "/api/integrations/im-mall/users"


class MallSyncError(Exception):
    """商城不可达，或返回了非 2xx / 不符合契约的响应。"""


def sign_request(*, secret: str, method: str, timestamp: str, request_id: str, body: bytes) -> str:
    """签名串与方法、时间戳、请求 ID 和原始请求体绑定，返回 `sha256=<hex>`。"""
    message = b"\n".join((method.upper().encode(), timestamp.encode(), request_id.encode(), body))
    digest = hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def _error_reason(response: httpx.Response) -> str:
    """只取商城的错误标识，不回显可能含用户数据的响应体。"""
    try:
        body = response.json()
    except ValueError:
        return "invalid response"
    if isinstance(body, dict) and isinstance(body.get("error"), str):
        return body["error"][:200]
    return "invalid response"


class MallClient:
    """商城同步接口的 HTTP 客户端；测试可以注入 transport。"""

    def __init__(
        self,
        settings: Settings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.time,
    ):
        if not settings.mall_base_url or not settings.mall_sync_secret:
            raise ValueError("mall sync requires MALL_BASE_URL and MALL_SYNC_SECRET")
        self._secret = settings.mall_sync_secret.get_secret_value()
        self._clock = clock
        self._client = httpx.AsyncClient(
            base_url=settings.mall_base_url.rstrip("/"),
            timeout=settings.mall_sync_timeout_seconds,
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _request(self, method: str, path: str, payload: dict | None = None) -> httpx.Response:
        body = (
            b""
            if payload is None
            else json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        )
        timestamp = str(int(self._clock()))
        request_id = uuid.uuid4().hex
        headers = {
            "X-IM-Timestamp": timestamp,
            "X-IM-Request-Id": request_id,
            "X-IM-Signature": sign_request(
                secret=self._secret,
                method=method,
                timestamp=timestamp,
                request_id=request_id,
                body=body,
            ),
        }
        if payload is not None:
            headers["Content-Type"] = "application/json"
        try:
            response = await self._client.request(method, path, content=body, headers=headers)
        except httpx.HTTPError as exc:
            # 异常信息可能带 URL，但不含请求体与密钥。
            raise MallSyncError(f"request failed: {exc.__class__.__name__}") from exc
        if response.status_code >= 400:
            raise MallSyncError(f"mall returned {response.status_code}: {_error_reason(response)}")
        return response

    async def sync_users(self, users: Sequence[MallUserPayload]) -> list[MallSyncItemResult]:
        """推送一批用户，返回商城逐条的处理结果；整批失败时抛出 MallSyncError。"""
        payload = {"users": [user.model_dump(mode="json", by_alias=True) for user in users]}
        response = await self._request("POST", SYNC_PATH, payload)
        try:
            parsed = MallSyncResponse.model_validate(response.json())
        except ValueError as exc:
            raise MallSyncError("invalid sync response") from exc
        return parsed.results

    async def list_users(self) -> list[MallRemoteUser]:
        """读取商城的全部用户摘要，用于对账与发现只存在于商城的账号。"""
        response = await self._request("GET", USERS_PATH)
        try:
            parsed = MallUserListResponse.model_validate(response.json())
        except ValueError as exc:
            raise MallSyncError("invalid user list response") from exc
        return parsed.users
