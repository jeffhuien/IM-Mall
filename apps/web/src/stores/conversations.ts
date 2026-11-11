import * as api from "@im-mall/api-client";
import type { ConversationDetail, ConversationSummary, Message } from "@im-mall/api-client";

const PREVIEW_LENGTH = 60;

/** 按最近消息时间倒序，还没有消息的按创建时间；相同时按 id 倒序（P1-04 2.6 节）。ISO 时间字符串可以直接按字典序比较。 */
function newestFirst(a: ConversationSummary, b: ConversationSummary): number {
  const byTime = (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);
  return byTime || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);
}

function summaryOf(detail: ConversationDetail): ConversationSummary {
  const { creatorId: _creatorId, members: _members, ...summary } = detail;
  return summary;
}

/** 会话列表（docs/design/P1-04 7.3 节）：排序、最后一条消息的摘要、实时更新。 */
export const useConversationsStore = defineStore("conversations", () => {
  const status = ref<"idle" | "loading" | "ready" | "error">("idle");
  const conversations = ref<ConversationSummary[]>([]);

  /** 进行中的刷新：并发调用共用这一次请求。 */
  let refreshing: Promise<void> | null = null;

  /** 新增或替换一个会话，并重新排序。 */
  function upsert(summary: ConversationSummary) {
    conversations.value = [...conversations.value.filter(item => item.id !== summary.id), summary].toSorted(newestFirst);
  }

  /** 已加载过时，刷新期间保留旧数据，失败也只把错误交给调用方。 */
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      if (status.value !== "ready") status.value = "loading";
      try {
        conversations.value = (await api.listConversations()).toSorted(newestFirst);
        status.value = "ready";
      } catch (error) {
        if (status.value !== "ready") status.value = "error";
        throw error;
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /** 创建或获取与好友的私聊。私聊有消息后才出现在列表中（P1-04 2.2 节）。 */
  async function openDirect(userId: string) {
    const detail = await api.createDirect(userId);
    if (detail.lastSeq > 0) upsert(summaryOf(detail));
    return detail;
  }

  async function createGroup(title: string, memberIds: string[]) {
    const detail = await api.createGroup(title, memberIds);
    upsert(summaryOf(detail));
    return detail;
  }

  /** 新消息（实时事件或自己发送成功）：更新摘要并排到最前。列表里没有这个会话时重新拉取列表。 */
  function receive(message: Message) {
    const current = conversations.value.find(item => item.id === message.conversationId);
    if (!current) {
      // 私聊的第一条消息、别的标签页新建的群聊，都靠这条规则出现在列表中。
      refresh().catch(() => {});
      return;
    }
    if (message.seq <= current.lastSeq) return;
    upsert({
      ...current,
      lastSeq: message.seq,
      lastMessageAt: message.createdAt,
      lastMessage: {
        seq: message.seq,
        senderId: message.sender.id,
        senderName: message.sender.displayName,
        content: [...message.content].slice(0, PREVIEW_LENGTH).join("").replaceAll("\n", " "),
        createdAt: message.createdAt,
      },
    });
  }

  /** 被拉进新群聊（实时事件 conversation.created）。 */
  function added(summary: ConversationSummary) {
    upsert(summary);
  }

  /** 不再是好友时，私聊改为不能发送。 */
  function setCanSend(conversationId: string, canSend: boolean) {
    const current = conversations.value.find(item => item.id === conversationId);
    if (current) current.canSend = canSend;
  }

  return { status, conversations, refresh, openDirect, createGroup, receive, added, setCanSend };
});
