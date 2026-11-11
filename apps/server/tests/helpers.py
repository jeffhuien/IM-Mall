"""测试共用的辅助函数。"""

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.db.ids import new_id
from app.modules.auth.context import AuthContext
from app.modules.auth.schemas import CaptchaAnswer
from app.modules.auth.tokens import create_access_token
from app.modules.users.models import User

# 测试中直接写入存储的图形验证码答案；提交时用小写，顺带覆盖“不区分大小写”。
KNOWN_CAPTCHA = "ABCD"


def known_captcha(client: TestClient) -> dict[str, str]:
    """在应用的验证码存储中放入一个答案已知的图形验证码，返回请求体中的 captcha 字段。"""
    assert client.portal is not None, "需要在 with TestClient(...) 内调用"
    store = cast(FastAPI, client.app).state.auth.captcha_store
    captcha_id = client.portal.call(store.put, KNOWN_CAPTCHA)
    return {"id": captcha_id, "code": KNOWN_CAPTCHA.lower()}


async def known_captcha_answer(ctx: AuthContext) -> CaptchaAnswer:
    """service 层测试用：同上，返回 CaptchaAnswer。"""
    return CaptchaAnswer(id=await ctx.captcha_store.put(KNOWN_CAPTCHA), code=KNOWN_CAPTCHA.lower())


def bearer(user: User) -> dict[str, str]:
    """直接签发 access token 的请求头，省去登录（resolve_user 不查询 auth_sessions）。"""
    token = create_access_token(user.id, new_id(), get_settings(), datetime.now(UTC))
    return {"Authorization": f"Bearer {token}"}


class FakeRealtime:
    """记录投递的实时事件；fail 为 True 时模拟投递失败。

    to_users 按用户展开记录，与 to_user 的记录格式相同，断言时不区分投递方式。
    """

    def __init__(self):
        self.events: list[tuple[UUID, str, dict[str, Any]]] = []
        self.fail = False

    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        if self.fail:
            raise ConnectionError("socket server down")
        self.events.append((user_id, event, data))

    async def to_users(
        self,
        user_ids: Sequence[UUID],
        event: str,
        data: dict[str, Any],
        *,
        skip_sid: str | None = None,
    ) -> None:
        if self.fail:
            raise ConnectionError("socket server down")
        self.events.extend((user_id, event, data) for user_id in user_ids)
