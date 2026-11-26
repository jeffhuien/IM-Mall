import type { AiReplyRef, Features, Message } from "@im-mall/api-client";

export interface AiStreaming {
  triggerMessageId: string;
  /** 到目前为止的全文；空字符串表示还没收到文字（显示“正在回复…”）。 */
  text: string;
}

/**
 * AI 助手（docs/design/P3-06 第 6 节）：是否启用，以及各会话里正在生成的回复。
 * 流式文字只在内存里，不落库：回复写入后服务端推送普通的 message.created，收到时移除临时气泡。
 */
export const useAiStore = defineStore("ai", () => {
  /** 启用时为 AI 助手的用户 ID，未启用时为 null（入口、邀请选项都不显示）。 */
  const assistantId = ref<string | null>(null);
  /** 会话 ID → 正在生成的回复；一个会话同时只显示最新的一轮。 */
  const streaming = reactive(new Map<string, AiStreaming>());

  function applyFeatures(features: Features) {
    assistantId.value = features.aiAssistant?.userId ?? null;
  }

  /** 开始一轮（重试时也会再发）：清空重来。 */
  function started(ref: AiReplyRef) {
    streaming.set(ref.conversationId, { triggerMessageId: ref.triggerMessageId, text: "" });
  }

  function delta(ref: AiReplyRef & { text: string }) {
    streaming.set(ref.conversationId, { triggerMessageId: ref.triggerMessageId, text: ref.text });
  }

  function failed(ref: AiReplyRef) {
    if (streaming.get(ref.conversationId)?.triggerMessageId === ref.triggerMessageId) streaming.delete(ref.conversationId);
  }

  /** 正式回复到达：移除对应的临时气泡。 */
  function messageArrived(message: Message) {
    const current = streaming.get(message.conversationId);
    if (current && message.clientMessageId === aiReplyClientId(current.triggerMessageId)) streaming.delete(message.conversationId);
  }

  function reset() {
    streaming.clear();
  }

  return { assistantId, streaming, applyFeatures, started, delta, failed, messageArrived, reset };
});
