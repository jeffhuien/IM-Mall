import type { AiAction, AiActionStatus, AiActionTool } from "@im-mall/api-client";

// AI 助手（docs/design/P3-06）：内置机器人账号的固定 ID 与相关的小工具。

/** 与后端 app/modules/ai/bot.py 的 AI_ASSISTANT_ID 相同：由迁移插入，ID 固定。 */
export const AI_ASSISTANT_ID = "01a20000-0000-7000-8000-00000000a1a1";

export function isAiAssistant(id: string | null | undefined): boolean {
  return id === AI_ASSISTANT_ID;
}

/** AI 助手回复的 clientMessageId：`ai:` 加触发消息 ID（去掉连字符），用来把流式气泡换成正式消息。 */
export function aiReplyClientId(triggerMessageId: string): string {
  return "ai:" + triggerMessageId.replaceAll("-", "");
}

// ---- 智能体的确认卡片（docs/design/P3-07 第 4、9 节） ----

/** 确认卡片消息的 clientMessageId 前缀：`aa:` 加触发消息 ID（去掉连字符）。卡片到达时移除这一轮的临时气泡。 */
export function aiCardClientIdPrefix(triggerMessageId: string): string {
  return "aa:" + triggerMessageId.replaceAll("-", "") + ":";
}

export const AI_ACTION_TITLES: Record<AiActionTool, string> = {
  create_group: "建群",
  invite_to_group: "邀请进群",
  send_friend_request: "加好友",
};

export const AI_ACTION_STATUS_TEXT: Record<AiActionStatus, string> = {
  pending: "待确认",
  expired: "已过期，没有执行",
  confirmed: "已确认，正在执行…",
  executing: "正在执行…",
  cancelled: "已取消",
  succeeded: "已完成",
  failed: "没有完成",
};

/** 按当前时间计算的状态：pending 且已过 expiresAt 视为 expired（服务端不推送过期）。 */
export function effectiveActionStatus(action: AiAction, now: number): AiActionStatus {
  return action.status === "pending" && now >= Date.parse(action.expiresAt) ? "expired" : action.status;
}

/** 剩余时间“m:ss”。 */
export function formatRemaining(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
