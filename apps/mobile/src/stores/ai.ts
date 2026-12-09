// AI 助手，对应 apps/web/src/stores/ai.ts（docs/design/P3-06 第 6 节）：是否启用，以及各会话里正在生成的回复。
// 流式文字只在内存里，不落库：回复写入后服务端推送普通的 message.created，收到时移除临时气泡。
// 私聊里的智能体（P3-07）在一轮中会多次调用模型：每次开始时清空文字、保留进度行；停在确认卡片上时，卡片消息到达也移除临时气泡。
import * as api from "@im-mall/api-client";
import type { AiReplyRef, Features, Message } from "@im-mall/api-client";
import { create } from "zustand";
import { aiCardClientIdPrefix, aiReplyClientId } from "../ai";
import { registerStoreReset } from "../platform";

export type AiStreaming = {
  triggerMessageId: string;
  /** 到目前为止的全文；空字符串表示还没收到文字（显示“正在回复…”）。 */
  text: string;
  /** 本轮执行工具的进度行（docs/design/P3-07 第 7 节），按顺序显示在气泡上方，不落库。 */
  progress: string[];
};

type AiState = {
  /** 启用时为 AI 助手的用户 ID，未启用时为 null（会话列表的入口不显示）。 */
  assistantId: string | null;
  /** 会话 ID → 正在生成的回复；一个会话同时只显示最新的一轮。 */
  streaming: Record<string, AiStreaming>;
  /** 读取功能开关（AI 助手是否启用）。每次连上实时连接时调用；拿不到就保持原样，下次再试。 */
  refreshFeatures: () => Promise<void>;
  applyFeatures: (features: Features) => void;
  /** 开始一次模型调用（重试时也会再发）：清空文字；同一轮的进度行保留。 */
  started: (ref: AiReplyRef) => void;
  delta: (ref: AiReplyRef & { text: string }) => void;
  progress: (ref: AiReplyRef & { text: string }) => void;
  /** 本次生成失败、将要重试：移除半截回复。最终失败时服务端会以 AI 助手身份发一条“暂时无法回答”的普通消息。 */
  failed: (ref: AiReplyRef) => void;
  /** 机器人发的正式回复或确认卡片到达：移除对应的临时气泡。 */
  messageArrived: (message: Message) => void;
  /** 断线期间可能错过了 delta 和正式消息，重连后丢掉所有临时气泡（还在生成的下一次 delta 会重新显示）。 */
  clearStreaming: () => void;
};

export const useAiStore = create<AiState>()((set, get) => {
  /** 同一轮（触发消息相同）的当前状态。 */
  const current = (ref: AiReplyRef) => {
    const found = get().streaming[ref.conversationId];
    return found?.triggerMessageId === ref.triggerMessageId ? found : undefined;
  };

  function setStreaming(ref: AiReplyRef, value: Omit<AiStreaming, "triggerMessageId">) {
    set(state => ({ streaming: { ...state.streaming, [ref.conversationId]: { triggerMessageId: ref.triggerMessageId, ...value } } }));
  }

  function remove(conversationId: string) {
    set(state => ({ streaming: Object.fromEntries(Object.entries(state.streaming).filter(([id]) => id !== conversationId)) }));
  }

  registerStoreReset(() => set({ assistantId: null, streaming: {} }));

  return {
    assistantId: null,
    streaming: {},

    async refreshFeatures() {
      try {
        get().applyFeatures(await api.getFeatures());
      } catch {
        // 保持原样，下次连上时再试。
      }
    },

    applyFeatures(features) {
      set({ assistantId: features.aiAssistant?.userId ?? null });
    },

    started(ref) {
      setStreaming(ref, { text: "", progress: current(ref)?.progress ?? [] });
    },

    delta(ref) {
      setStreaming(ref, { text: ref.text, progress: current(ref)?.progress ?? [] });
    },

    progress(ref) {
      const found = current(ref);
      setStreaming(ref, { text: found?.text ?? "", progress: [...(found?.progress ?? []), ref.text] });
    },

    failed(ref) {
      if (current(ref)) remove(ref.conversationId);
    },

    messageArrived(message) {
      const found = get().streaming[message.conversationId];
      if (!found) return;
      const id = message.clientMessageId;
      if (id === aiReplyClientId(found.triggerMessageId) || id.startsWith(aiCardClientIdPrefix(found.triggerMessageId))) remove(message.conversationId);
    },

    clearStreaming() {
      set({ streaming: {} });
    },
  };
});
