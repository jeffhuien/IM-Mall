"""经 LangChain 调用大模型（docs/design/P3-06 4.4 节）。

业务代码只依赖 LangChain 的聊天模型接口（BaseChatModel 的 astream），服务商由配置决定：
默认 DeepSeek（langchain-deepseek 的 ChatDeepSeek），也可以接任何兼容 OpenAI 接口的服务商。
langchain 只在这里延迟导入：API 进程和 queue 命令不加载它（导入约多占 85 MB 内存）。
"""

import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Protocol

from app.core.config import Settings
from app.modules.ai.context import SYSTEM_PROMPT, ContextMessage

MAX_OUTPUT_TOKENS = 1024
REQUEST_TIMEOUT_SECONDS = 90


class ChatModel(Protocol):
    """用到的 LangChain 聊天模型接口；测试里换成假模型。"""

    def astream(self, input: Any, **kwargs: Any) -> Any: ...


@dataclass
class Reply:
    text: str
    # 服务商返回的结束原因：stop 正常结束，length 达到长度上限，content_filter 被内容审核拦截。
    finish_reason: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    first_token_ms: int | None = None


@lru_cache(maxsize=4)
def _create_model(provider: str, api_key: str, base_url: str | None, model: str) -> ChatModel:
    common: dict[str, Any] = {
        "model": model,
        "api_key": api_key,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "timeout": REQUEST_TIMEOUT_SECONDS,
        # 重试统一交给任务（10 秒、60 秒），避免 SDK 和队列两层重复重试。
        "max_retries": 0,
        # 流式时最后一块带上 token 用量。
        "stream_usage": True,
    }
    if provider == "deepseek":
        from langchain_deepseek import ChatDeepSeek

        return ChatDeepSeek(
            **common,
            # 聊天不需要思考模式（DeepSeek 默认开启，会增加等待和费用）。
            extra_body={"thinking": {"type": "disabled"}},
        )
    from langchain_openai import ChatOpenAI

    return ChatOpenAI(**common, base_url=base_url)


def get_chat_model(settings: Settings) -> ChatModel:
    """按配置创建（并缓存）聊天模型对象，进程内复用。"""
    assert settings.ai_api_key is not None
    return _create_model(
        settings.ai_provider,
        settings.ai_api_key.get_secret_value(),
        settings.ai_base_url,
        settings.ai_model,
    )


def to_langchain(context: Sequence[ContextMessage]) -> list[Any]:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    messages: list[Any] = [SystemMessage(SYSTEM_PROMPT)]
    for item in context:
        messages.append(HumanMessage(item.text) if item.role == "user" else AIMessage(item.text))
    return messages


async def stream_reply(
    model: ChatModel,
    context: Sequence[ContextMessage],
    on_text: Callable[[str], Awaitable[None]],
) -> Reply:
    """流式生成回复；每收到一块文字就以“目前为止的全文”调用 on_text。"""
    started = time.monotonic()
    reply = Reply(text="")
    async for chunk in model.astream(to_langchain(context)):
        piece = chunk.content if isinstance(chunk.content, str) else ""
        if piece:
            if reply.first_token_ms is None:
                reply.first_token_ms = int((time.monotonic() - started) * 1000)
            reply.text += piece
            await on_text(reply.text)
        usage = getattr(chunk, "usage_metadata", None)
        if usage:
            reply.input_tokens = usage.get("input_tokens")
            reply.output_tokens = usage.get("output_tokens")
        finish = (getattr(chunk, "response_metadata", None) or {}).get("finish_reason")
        if finish:
            reply.finish_reason = finish
    return reply
