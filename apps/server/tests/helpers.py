"""测试共用的辅助函数。"""

from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.modules.auth.context import AuthContext
from app.modules.auth.schemas import CaptchaAnswer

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
