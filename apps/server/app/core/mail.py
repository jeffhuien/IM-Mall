"""发送邮件（纯文本，可附带 HTML 版本）。

由 MAIL_BACKEND 选择实现：console 只写日志，smtp 经邮箱服务商的 SMTP 服务器发送。

smtplib 是阻塞的，在线程中执行；每封邮件新建一次连接，P1 发信量很小，不维护连接池。
"""

import logging
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from typing import Protocol

import anyio

from app.core.config import Settings

logger = logging.getLogger("im_mall.mail")

# 连接、登录、发送每一步的超时；超时按发送失败处理。
SMTP_TIMEOUT_SECONDS = 10


class MailError(Exception):
    """邮件没有成功交给 SMTP 服务器（连接、认证或投递被拒绝）。"""


@dataclass(frozen=True)
class MailMessage:
    to: str
    subject: str
    # 纯文本正文必填：不显示 HTML 的客户端和垃圾邮件过滤都会用到它。
    text: str
    html: str | None = None


class Mailer(Protocol):
    async def send(self, message: MailMessage) -> None:
        """失败时抛 MailError。"""


def mask_email(email: str) -> str:
    """日志中的邮箱只保留首字符和域名：alice@example.com → a***@example.com。"""
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}"


class ConsoleMailer:
    """本地开发用：纯文本正文写入日志（HTML 太长，不写），不真正发送。生产环境禁止使用。"""

    async def send(self, message: MailMessage) -> None:
        logger.info(
            "mail_console_delivered to=%s subject=%s\n%s", message.to, message.subject, message.text
        )


class SmtpMailer:
    def __init__(self, settings: Settings):
        # 配置校验（Settings.check_mail）已保证 smtp 模式下这些项都有值，这里只为收窄类型。
        sender = settings.mail_sender
        assert settings.smtp_host and settings.smtp_username and settings.smtp_password and sender
        self._host = settings.smtp_host
        self._port = settings.smtp_port
        self._security = settings.smtp_security
        self._username = settings.smtp_username
        self._password = settings.smtp_password
        self._sender = sender
        self._sender_name = settings.mail_from_name

    def _build(self, message: MailMessage) -> EmailMessage:
        email = EmailMessage()
        email["From"] = formataddr((self._sender_name, self._sender))
        email["To"] = message.to
        email["Subject"] = message.subject
        email["Message-ID"] = make_msgid(domain=self._sender.partition("@")[2] or None)
        email.set_content(message.text)
        if message.html is not None:
            # multipart/alternative：客户端优先显示 HTML，不支持时显示纯文本。
            email.add_alternative(message.html, subtype="html")
        return email

    def _send_blocking(self, email: EmailMessage) -> None:
        context = ssl.create_default_context()
        if self._security == "ssl":
            smtp = smtplib.SMTP_SSL(
                self._host, self._port, timeout=SMTP_TIMEOUT_SECONDS, context=context
            )
        else:
            smtp = smtplib.SMTP(self._host, self._port, timeout=SMTP_TIMEOUT_SECONDS)
        with smtp:
            if self._security == "starttls":
                smtp.starttls(context=context)
            smtp.login(self._username, self._password.get_secret_value())
            smtp.send_message(email)

    async def send(self, message: MailMessage) -> None:
        try:
            await anyio.to_thread.run_sync(self._send_blocking, self._build(message))
        except (smtplib.SMTPException, OSError) as exc:
            # 异常信息可能含服务器的响应文本，不含密码；不记录正文（含验证码）。
            logger.warning(
                "mail_smtp_failed to=%s host=%s error=%s",
                mask_email(message.to),
                self._host,
                type(exc).__name__,
            )
            raise MailError(str(exc)) from exc


def create_mailer(settings: Settings) -> Mailer:
    return SmtpMailer(settings) if settings.mail_backend == "smtp" else ConsoleMailer()
