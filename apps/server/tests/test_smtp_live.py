"""用 .env 中的 SMTP 配置真实发送一封注册验证码邮件，检查邮箱配置是否可用。

默认跳过；设置收件邮箱后才会执行（-s 显示发出的验证码，便于和收到的邮件核对）：

    PowerShell：$env:SMTP_TEST_TO="you@example.com"; uv run pytest tests/test_smtp_live.py -s
    Bash：      SMTP_TEST_TO=you@example.com uv run pytest tests/test_smtp_live.py -s

只发信，不写数据库，收到的验证码不能用于注册。
"""

import os
from pathlib import Path

import pytest

from app.core.config import Settings
from app.core.mail import SmtpMailer, mask_email
from app.modules.auth.registration import new_email_code, register_message

RECIPIENT = os.environ.get("SMTP_TEST_TO", "").strip()
ENV_FILE = Path(__file__).resolve().parents[1] / ".env"

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not RECIPIENT, reason="设置 SMTP_TEST_TO（收件邮箱）后才会真实发信"),
]


async def test_send_register_code_email_via_smtp():
    # conftest 设置的环境变量优先于 .env，所以数据库、密钥仍是测试值，邮件配置来自 .env。
    settings = Settings(_env_file=ENV_FILE)  # pyright: ignore[reportCallIssue]
    assert settings.mail_backend == "smtp", f"{ENV_FILE} 中需要 MAIL_BACKEND=smtp 及 SMTP_* 配置"

    code = new_email_code()
    # 失败时抛 MailError，信息中带 SMTP 服务器的响应（如授权码错误时的 535）。
    await SmtpMailer(settings).send(register_message(RECIPIENT, code))

    print(
        f"\n已通过 {settings.smtp_host}:{settings.smtp_port}（{settings.smtp_security}）"
        f"发送到 {mask_email(RECIPIENT)}，验证码 {code}"
    )
