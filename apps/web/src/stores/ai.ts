import type { AiReplyRef, Features, Message } from "@im-mall/api-client";

export interface AiStreaming {
  triggerMessageId: string;
  /** 到目前为止的全文；空字符串表示还没收到文字（显示“正在回复…”）。 */
  text: string;
  /** 本轮执行工具的进度行（docs/design/P3-07 第 7 节），按顺序显示在气泡上方，不落库。 */
  progress: string[];
}

/**
 * AI 助手（docs/design/P3-06 第 6 节）：是否启用，以及各会话里正在生成的回复。
 * 流式文字只在内存里，不落库：回复写入后服务端推送普通的 message.created，收到时移除临时气泡。
 * 私聊里的智能体（P3-07）在一轮中会多次调用模型：每次开始时清空文字、保留进度行；
 * 停在确认卡片上时，卡片消息到达也移除临时气泡。
 */
export const useAiStore = defineStore("ai", () => {
  /** 启用时为 AI 助手的用户 ID，未启用时为 null（入口、邀请选项都不显示）。 */
  const assistantId = ref<string | null>(null);
  /** 会话 ID → 正在生成的回复；一个会话同时只显示最新的一轮。 */
  const streaming = reactive(new Map<string, AiStreaming>());

  function applyFeatures(features: Features) {
    assistantId.value = features.aiAssistant?.userId ?? null;
  }

  function current(ref: AiReplyRef): AiStreaming | undefined {
    const found = streaming.get(ref.conversationId);
    return found?.triggerMessageId === ref.triggerMessageId ? found : undefined;
  }

  /** 开始一次模型调用（重试时也会再发）：清空文字；同一轮的进度行保留。 */
  function started(ref: AiReplyRef) {
    const lines = current(ref)?.progress ?? [];
    streaming.set(ref.conversationId, { triggerMessageId: ref.triggerMessageId, text: "", progress: lines });
  }

  function delta(ref: AiReplyRef & { text: string }) {
    const lines = current(ref)?.progress ?? [];
    streaming.set(ref.conversationId, { triggerMessageId: ref.triggerMessageId, text: ref.text, progress: lines });
  }

  function progress(ref: AiReplyRef & { text: string }) {
    const found = current(ref);
    if (found) found.progress.push(ref.text);
    else streaming.set(ref.conversationId, { triggerMessageId: ref.triggerMessageId, text: "", progress: [ref.text] });
  }

  function failed(ref: AiReplyRef) {
    if (current(ref)) streaming.delete(ref.conversationId);
  }

  /** 正式回复或确认卡片到达：移除对应的临时气泡。 */
  function messageArrived(message: Message) {
    const found = streaming.get(message.conversationId);
    if (!found) return;
    const id = message.clientMessageId;
    if (id === aiReplyClientId(found.triggerMessageId) || id.startsWith(aiCardClientIdPrefix(found.triggerMessageId))) {
      streaming.delete(message.conversationId);
    }
  }

  function reset() {
    streaming.clear();
  }

  return { assistantId, streaming, applyFeatures, started, delta, progress, failed, messageArrived, reset };
});
