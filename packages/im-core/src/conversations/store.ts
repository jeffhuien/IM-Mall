import type { ConversationEvent } from "@im-mall/api-client";
import type { ConversationDetail, ConversationsApi, ConversationSummary, Message, MessagePreview } from "./api";

export interface ConversationSnapshot {
  status: "idle" | "loading" | "ready" | "error";
  /** 按最近消息时间倒序，还没有消息的按创建时间；相同时按 id 倒序（P1-04 2.6 节）。 */
  conversations: ConversationSummary[];
}

export interface ConversationStore {
  subscribe(listener: () => void): () => void;
  /** 状态不变时返回同一引用。 */
  getSnapshot(): ConversationSnapshot;
  /** 并发调用共享同一次请求。已加载过时刷新期间 status 保持 ready。 */
  refresh(): Promise<void>;
  /** 创建或获取私聊；只有 lastSeq > 0 时才合并进列表（私聊有消息才出现，2.2 节）。 */
  openDirect(userId: string): Promise<ConversationDetail>;
  createGroup(title: string, memberIds: string[]): Promise<ConversationDetail>;
  /** 更新摘要并重新排序；旧 seq 不覆盖新摘要；未知会话触发 refresh。 */
  applyMessage(message: Message): void;
  applyEvent(event: ConversationEvent): void;
  setCanSend(conversationId: string, canSend: boolean): void;
  /** 退出登录时调用：清空状态，丢弃进行中的请求结果。 */
  clear(): void;
}

const IDLE: ConversationSnapshot = { status: "idle", conversations: [] };
const PREVIEW_LENGTH = 60;

function sortKey(conversation: ConversationSummary): string {
  return conversation.lastMessageAt ?? conversation.createdAt;
}

/** 固定格式的 ISO 时间字符串可以直接按字典序比较。 */
function compare(a: ConversationSummary, b: ConversationSummary): number {
  const byTime = sortKey(b).localeCompare(sortKey(a));
  return byTime || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);
}

function preview(message: Message): MessagePreview {
  return {
    seq: message.seq,
    senderId: message.sender.id,
    senderName: message.sender.displayName,
    content: [...message.content].slice(0, PREVIEW_LENGTH).join("").replaceAll("\n", " "),
    createdAt: message.createdAt,
  };
}

function summaryOf(detail: ConversationDetail): ConversationSummary {
  const { creatorId: _creatorId, members: _members, ...summary } = detail;
  return summary;
}

/** 会话列表状态（docs/design/P1-04 7.3 节）。不依赖任何平台全局对象。 */
export function createConversationStore(api: ConversationsApi): ConversationStore {
  const listeners = new Set<() => void>();
  let snapshot: ConversationSnapshot = IDLE;
  let inflight: Promise<void> | null = null;
  // clear() 时递增；进行中的请求完成时若已变化，丢弃结果。
  let generation = 0;

  function update(next: ConversationSnapshot) {
    if (next.status === snapshot.status && next.conversations === snapshot.conversations) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function setConversations(conversations: ConversationSummary[]) {
    update({ ...snapshot, conversations: [...conversations].sort(compare) });
  }

  function upsert(summary: ConversationSummary) {
    setConversations([...snapshot.conversations.filter(item => item.id !== summary.id), summary]);
  }

  async function doRefresh() {
    const started = generation;
    if (snapshot.status !== "ready") update({ ...snapshot, status: "loading" });
    try {
      const conversations = await api.listConversations();
      if (started === generation) update({ status: "ready", conversations: [...conversations].sort(compare) });
    } catch (error) {
      // 已加载过时保留旧数据，只把错误交给调用方。
      if (started === generation && snapshot.status !== "ready") update({ ...snapshot, status: "error" });
      throw error;
    }
  }

  function refresh(): Promise<void> {
    if (!inflight) {
      const current = doRefresh().finally(() => {
        if (inflight === current) inflight = null;
      });
      inflight = current;
    }
    return inflight;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getSnapshot: () => snapshot,

    refresh,

    async openDirect(userId) {
      const started = generation;
      const detail = await api.createDirect(userId);
      if (started === generation && detail.lastSeq > 0) upsert(summaryOf(detail));
      return detail;
    },

    async createGroup(title, memberIds) {
      const started = generation;
      const detail = await api.createGroup(title, memberIds);
      if (started === generation) upsert(summaryOf(detail));
      return detail;
    },

    applyMessage(message) {
      const current = snapshot.conversations.find(item => item.id === message.conversationId);
      if (!current) {
        // 私聊的第一条消息、创建者其他标签页中的新群聊，都靠这条规则出现在列表中。
        refresh().catch(() => {});
        return;
      }
      if (message.seq <= current.lastSeq) return;
      upsert({ ...current, lastSeq: message.seq, lastMessage: preview(message), lastMessageAt: message.createdAt });
    },

    applyEvent(event) {
      if (event.event === "conversation.created") upsert(event.data);
    },

    setCanSend(conversationId, canSend) {
      const current = snapshot.conversations.find(item => item.id === conversationId);
      if (current && current.canSend !== canSend) upsert({ ...current, canSend });
    },

    clear() {
      generation++;
      inflight = null;
      update(IDLE);
    },
  };
}
