import * as api from "@im-mall/api-client";
import type { ConversationDetail, ConversationSummary, Message, ReadState } from "@im-mall/api-client";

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

/** 会话列表（docs/design/P1-04 7.3 节）：排序、最后一条消息的摘要、未读数、实时更新。 */
export const useConversationsStore = defineStore("conversations", () => {
  const status = ref<"idle" | "loading" | "ready" | "error">("idle");
  const conversations = ref<ConversationSummary[]>([]);
  /** 上次打开的会话：从别的页面回到聊天页时恢复，不再默认打开列表第一项。只在内存里，刷新页面后由地址栏的 ?c= 恢复。 */
  const lastOpenedId = ref<string | null>(null);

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

  /** “消息”导航上的角标：全部会话的未读数之和。 */
  const totalUnread = computed(() => conversations.value.reduce((sum, item) => sum + item.unreadCount, 0));

  /** 新消息（实时事件或自己发送成功）：更新摘要、未读数并排到最前。列表里没有这个会话时重新拉取列表。 */
  function receive(message: Message) {
    const current = conversations.value.find(item => item.id === message.conversationId);
    if (!current) {
      // 私聊的第一条消息、别的标签页新建的群聊，都靠这条规则出现在列表中。
      refresh().catch(() => {});
      return;
    }
    if (message.seq <= current.lastSeq) return;
    // 自己发的消息：服务端已把自己的已读位置推进到这条，未读清零。
    const mine = message.sender.id === useAuthStore().user?.id;
    upsert({
      ...current,
      unreadCount: mine ? 0 : current.unreadCount + 1,
      lastSeq: message.seq,
      lastMessageAt: message.createdAt,
      lastMessage: {
        seq: message.seq,
        senderId: message.sender.id,
        senderName: message.sender.displayName,
        type: message.type,
        // 与服务端的摘要一致（docs/design/P2-01 5.3 节）：图片、文件显示占位文字。
        content: message.type === "image" ? "[图片]" : message.type === "file" ? "[文件]" : [...message.content].slice(0, PREVIEW_LENGTH).join("").replaceAll("\n", " "),
        createdAt: message.createdAt,
      },
    });
  }

  /** 标为已读到最新一条。先清掉本地的未读；请求失败时不提示，下次刷新列表会恢复成服务端的值。 */
  function markRead(conversationId: string) {
    const current = conversations.value.find(item => item.id === conversationId);
    if (!current?.unreadCount) return;
    current.unreadCount = 0;
    api.markRead(conversationId, current.lastSeq).catch(() => {});
  }

  /** 自己在别的标签页或设备上读过了（实时事件 conversation.read）。 */
  function readElsewhere(state: ReadState) {
    const current = conversations.value.find(item => item.id === state.conversationId);
    // 按本地的 lastSeq 计算：事件发出之后可能又来了新消息。
    if (current) current.unreadCount = Math.max(0, current.lastSeq - state.lastReadSeq);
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

  return { status, conversations, lastOpenedId, totalUnread, refresh, openDirect, createGroup, receive, markRead, readElsewhere, added, setCanSend };
});
