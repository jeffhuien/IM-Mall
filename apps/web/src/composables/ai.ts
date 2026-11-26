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
