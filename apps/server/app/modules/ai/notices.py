"""AI 助手的系统提示（后端写的固定文字，不经过模型）。

额度用完、调用失败、拒答、操作失效这些情况由后端判断，以 AI 助手身份回复固定文字。
它们不是模型说的话，不能进入下一次调用模型的上下文：否则模型会照着说“次数用完”
（2026-11-30 的问题，docs/design/P3-06 1.2、P3-07 1.2）。读取上下文时用 is_notice() 识别并丢掉。
"""

import re

TEXT_QUOTA_USER = "今天的提问次数已用完，明天再来吧。"
TEXT_QUOTA_ALL = "AI 助手今天太忙了，明天再来吧。"
TEXT_REFUSED = "这个问题我没法回答。"
TEXT_FAILED = "暂时无法回答，请稍后再试。"
# 智能体（P3-07）：确认的操作对应的线程已不在；步数用完而模型没有给出回答。
TEXT_STALE = "这个操作已失效，请重新告诉我要做什么。"
TEXT_STEP_LIMIT_FALLBACK = "这件事步骤太多了，我先停在这里。"

NOTICES = frozenset(
    {
        TEXT_QUOTA_USER,
        TEXT_QUOTA_ALL,
        TEXT_REFUSED,
        TEXT_FAILED,
        TEXT_STALE,
        TEXT_STEP_LIMIT_FALLBACK,
    }
)

# 群聊里的回复以“@提问人 ”开头（P3-06 4.5 节）。昵称不含空白以外的限制，按第一个空格切开。
_MENTION_PREFIX = re.compile(r"^@\S+ ")


# 说“次数用完”“额度不足”的话。额度只由后端判断，模型说这种话一定是说错了
# （照着历史里的系统提示学的）。
_QUOTA_CLAIM = re.compile(r"次数.{0,8}用完|额度.{0,8}(用完|用光|不足|没有了)")


def is_notice(content: str) -> bool:
    """AI 助手发的这条消息是不是系统提示（去掉群聊里的“@提问人 ”前缀后与固定文字相同）。"""
    return content in NOTICES or _MENTION_PREFIX.sub("", content, count=1) in NOTICES


def excluded_from_context(content: str) -> bool:
    """AI 助手的这条消息不交给模型：系统提示，或模型自己说的“次数用完”（不代表真实状态）。"""
    return is_notice(content) or _QUOTA_CLAIM.search(content) is not None
