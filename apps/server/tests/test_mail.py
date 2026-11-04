"""邮件配置校验、SmtpMailer（用假的 smtplib 连接，不连网）与注册邮件模板。"""

import smtplib

import pytest
from pydantic import ValidationError

from app.core import mail
from app.core.config import Settings
from app.core.mail import ConsoleMailer, MailError, MailMessage, SmtpMailer, create_mailer
from app.modules.auth.registration import register_message

BASE = {
    "database_url": "mysql+aiomysql://u:p@127.0.0.1:3306/db",
    "jwt_secret": "x" * 32,
}
SMTP = BASE | {
    "mail_backend": "smtp",
    "smtp_host": "smtp.qq.com",
    "smtp_username": "me@qq.com",
    "smtp_password": "auth-code",
}
MESSAGE = MailMessage(to="newbie@example.com", subject="IM Mall 注册验证码", text="验证码：123456")


def _settings(**values) -> Settings:
    # 不读开发者本机的 .env（其中可能已配置 SMTP），只用传入的值和 conftest 设置的环境变量。
    # _env_file 是 pydantic-settings 的动态参数，类型检查器不认识。
    return Settings(_env_file=None, **values)  # pyright: ignore[reportCallIssue]


def test_smtp_backend_requires_credentials():
    with pytest.raises(ValidationError, match="SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD"):
        _settings(**BASE, mail_backend="smtp")


def test_console_backend_is_rejected_in_production():
    with pytest.raises(ValidationError, match="not allowed in production"):
        _settings(**BASE, app_env="production")
    assert _settings(**SMTP, app_env="production").mail_backend == "smtp"


def test_create_mailer_and_sender_default():
    assert isinstance(create_mailer(_settings(**BASE)), ConsoleMailer)
    settings = _settings(**SMTP)
    assert isinstance(create_mailer(settings), SmtpMailer)
    assert settings.mail_sender == "me@qq.com"
    assert _settings(**SMTP, mail_from="noreply@example.com").mail_sender == "noreply@example.com"


def test_mask_email():
    assert mail.mask_email("alice@example.com") == "a***@example.com"


class FakeSmtp:
    instances: list["FakeSmtp"] = []
    error: Exception | None = None

    def __init__(self, host, port, timeout, context=None):
        self.host, self.port, self.timeout = host, port, timeout
        self.calls: list[str] = []
        self.sent = []
        FakeSmtp.instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.calls.append("quit")

    def starttls(self, context):
        self.calls.append("starttls")

    def login(self, username, password):
        self.calls.append(f"login {username} {password}")
        if FakeSmtp.error:
            raise FakeSmtp.error

    def send_message(self, message):
        self.sent.append(message)


@pytest.fixture
def fake_smtp(monkeypatch):
    FakeSmtp.instances = []
    FakeSmtp.error = None
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", FakeSmtp)
    monkeypatch.setattr(mail.smtplib, "SMTP", FakeSmtp)
    return FakeSmtp


@pytest.mark.anyio
async def test_smtp_ssl_sends_message(fake_smtp):
    await SmtpMailer(_settings(**SMTP)).send(MESSAGE)

    [smtp] = fake_smtp.instances
    assert (smtp.host, smtp.port) == ("smtp.qq.com", 465)
    assert smtp.calls == ["login me@qq.com auth-code", "quit"]
    [sent] = smtp.sent
    assert sent["To"] == "newbie@example.com"
    assert "me@qq.com" in sent["From"]
    assert sent["Subject"] == "IM Mall 注册验证码"
    assert "123456" in sent.get_content()


@pytest.mark.anyio
async def test_smtp_sends_html_as_alternative(fake_smtp):
    message = register_message("newbie@example.com", "482913")
    await SmtpMailer(_settings(**SMTP)).send(message)

    [sent] = fake_smtp.instances[0].sent
    assert sent.get_content_type() == "multipart/alternative"
    text, rich = sent.iter_parts()
    assert text.get_content_type() == "text/plain"
    assert "482913" in text.get_content()
    assert rich.get_content_type() == "text/html"
    assert "482913" in rich.get_content()


def test_register_message_renders_template():
    message = register_message("<x>@example.com", "482913")

    assert message.html is not None
    assert "${" not in message.html
    # 预览摘要与验证码框各一次。
    assert message.html.count("482913") == 2
    assert "10 分钟" in message.html
    assert "&lt;x&gt;@example.com" in message.html
    assert "<x>" not in message.html
    assert "验证码：482913" in message.text


@pytest.mark.anyio
async def test_smtp_starttls(fake_smtp):
    await SmtpMailer(_settings(**SMTP, smtp_security="starttls", smtp_port=587)).send(MESSAGE)

    [smtp] = fake_smtp.instances
    assert smtp.port == 587
    assert smtp.calls[0] == "starttls"


@pytest.mark.anyio
async def test_smtp_errors_become_mail_error(fake_smtp):
    fake_smtp.error = smtplib.SMTPAuthenticationError(535, b"bad auth")
    with pytest.raises(MailError):
        await SmtpMailer(_settings(**SMTP)).send(MESSAGE)
