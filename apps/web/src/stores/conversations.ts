import * as api from "@im-mall/api-client";
import type { ConversationDetail, ConversationSummary, MemberUpdate, Message, ReadState } from "@im-mall/api-client";

const PREVIEW_LENGTH = 60;

/** 按最近消息时间倒序，还没有消息的按创建时间；相同时按 id 倒序（P1-04 2.6 节）。ISO 时间字符串可以直接按字典序比较。 */
function newestFirst(a: ConversationSummary, b: ConversationSummary): number {
  const byTime = (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);
  return byTime || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);
}

/** 消息摘要，与服务端的一致（docs/design/P2-01 5.3 节）：图片、文件显示占位文字，文字截取前 60 个字符。 */
export function messagePreview(message: Message): string {
  if (message.type === "image") return "[图片]";
  if (message.type === "file") return "[文件]";
  return [...message.content].slice(0, PREVIEW_LENGTH).join("").replaceAll("\n", " ");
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
  /** 最近一次拉取到的会话详情（群管理操作或 conversation.updated 之后）：聊天页据此刷新详情面板与输入框。 */
  const freshDetail = shallowRef<ConversationDetail | null>(null);
  /** 最近一次被移出（或自己退出）的群聊；left 为 true 表示是自己退出的。title 用于提示。 */
  const lastRemoved = shallowRef<{ id: string; left: boolean; title: string | null } | null>(null);
  /**
   * 本页面内被移出的群聊（docs/design/P2-03 第 5 节）：留在列表中只读，已加载的消息可以继续看，
   * 不能发言；服务端已不返回它，刷新页面后消失。重新被邀请后恢复。
   */
  const kickedIds = reactive(new Set<string>());
  /** 正在退出的群聊：退出请求返回之前，conversation.removed 事件可能先到，据此判断不是被移出。 */
  const leaving = new Set<string>();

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
        const rows = await api.listConversations();
        // 服务端又返回了的（重新被邀请）不再只读；其余被移出的群聊在本页面内保留。
        for (const row of rows) restoreKicked(row.id);
        const kept = conversations.value.filter(item => kickedIds.has(item.id));
        conversations.value = [...rows, ...kept].toSorted(newestFirst);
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
    const me = useAuthStore().user?.id;
    upsert({
      ...current,
      unreadCount: mine ? 0 : current.unreadCount + 1,
      // 有人 @ 我（docs/design/P3-03 4.3 节）；自己发的消息把已读推进到最新，清除。
      mentionedMe: mine ? false : current.mentionedMe || (!!me && message.mentions.includes(me)),
      lastSeq: message.seq,
      lastMessageAt: message.createdAt,
      lastMessage: {
        seq: message.seq,
        senderId: message.sender.id,
        senderName: message.sender.displayName,
        type: message.type,
        content: messagePreview(message),
        createdAt: message.createdAt,
        recalledBy: null,
        recalledByName: null,
      },
    });
  }

  /**
   * 消息被撤回（docs/design/P2-04 第 5 节）：是最近一条时把摘要改为撤回形态，未读数不变。
   * 撤回的是未读消息、且正显示“[有人@我]”时，重新获取摘要：撤回的载荷不带 mentions，
   * 不知道它原来是否提及了我（P3-03 4.3 节）。
   */
  function applyRecall(message: Message) {
    const current = conversations.value.find(item => item.id === message.conversationId);
    if (current?.mentionedMe && message.seq > current.lastSeq - current.unreadCount) refreshMentioned(current.id);
    if (!current?.lastMessage || current.lastMessage.seq !== message.seq || !message.recall) return;
    upsert({ ...current, lastMessage: { ...current.lastMessage, content: "", recalledBy: message.recall.by.id, recalledByName: message.recall.by.displayName } });
  }

  function refreshMentioned(conversationId: string) {
    api
      .getConversation(conversationId)
      .then(detail => {
        const current = conversations.value.find(item => item.id === conversationId);
        if (current) current.mentionedMe = detail.mentionedMe;
      })
      .catch(() => {});
  }

  /** 标为已读到最新一条。先清掉本地的未读与“[有人@我]”；请求失败时不提示，下次刷新列表会恢复成服务端的值。 */
  function markRead(conversationId: string) {
    const current = conversations.value.find(item => item.id === conversationId);
    if (!current?.unreadCount || kickedIds.has(conversationId)) return;
    current.unreadCount = 0;
    current.mentionedMe = false;
    api.markRead(conversationId, current.lastSeq).catch(() => {});
  }

  /** 自己在别的标签页或设备上读过了（实时事件 conversation.read）。 */
  function readElsewhere(state: ReadState) {
    const current = conversations.value.find(item => item.id === state.conversationId);
    // 按本地的 lastSeq 计算：事件发出之后可能又来了新消息。
    if (!current) return;
    current.unreadCount = Math.max(0, current.lastSeq - state.lastReadSeq);
    // 读到了最新一条：其中的提及都已读过。没读完时保留，以服务端下次返回的为准。
    if (current.unreadCount === 0) current.mentionedMe = false;
  }

  /** 被拉进新群聊（实时事件 conversation.created），也可能是被移出后重新被邀请。 */
  function added(summary: ConversationSummary) {
    restoreKicked(summary.id);
    upsert(summary);
  }

  function restoreKicked(conversationId: string) {
    if (!kickedIds.delete(conversationId)) return;
    useMessagesStore().forget(conversationId);
  }

  // ---- 群管理（docs/design/P2-03 6.2 节） ----

  /** 重新拉取一个会话：更新列表中的摘要，并通过 freshDetail 交给聊天页。不是成员（404000）时从列表移除。 */
  async function reload(conversationId: string) {
    try {
      const detail = await api.getConversation(conversationId);
      restoreKicked(conversationId);
      if (detail.type === "group" || detail.lastSeq > 0) upsert(summaryOf(detail));
      freshDetail.value = detail;
      return detail;
    } catch (error) {
      if (error instanceof api.ApiError && error.code === api.ErrorCode.NOT_FOUND) removed(conversationId);
      throw error;
    }
  }

  /** 群名、成员、角色或禁言有变化（实时事件 conversation.updated）。 */
  function updated(conversationId: string) {
    reload(conversationId).catch(() => {});
  }

  /**
   * 被移出或退出了群聊（实时事件 conversation.removed，或自己退出成功）。
   * 自己退出：从列表中去掉。被移出：留在列表中只读（kickedIds），已加载的消息不再请求服务端。
   */
  function removed(conversationId: string) {
    const left = leaving.has(conversationId);
    const current = conversations.value.find(item => item.id === conversationId);
    if (left) {
      conversations.value = conversations.value.filter(item => item.id !== conversationId);
      if (lastOpenedId.value === conversationId) lastOpenedId.value = null;
    } else {
      if (kickedIds.has(conversationId)) return;
      kickedIds.add(conversationId);
      if (current) Object.assign(current, { canSend: false, unreadCount: 0 });
      useMessagesStore().freeze(conversationId);
    }
    lastRemoved.value = { id: conversationId, left, title: current?.title ?? null };
  }

  async function renameGroup(conversationId: string, title: string) {
    const detail = await api.renameGroup(conversationId, title);
    upsert(summaryOf(detail));
    freshDetail.value = detail;
  }

  async function inviteMembers(conversationId: string, userIds: string[]) {
    const joined = await api.addGroupMembers(conversationId, userIds);
    await reload(conversationId).catch(() => {});
    return joined;
  }

  async function updateMember(conversationId: string, userId: string, body: MemberUpdate) {
    await api.updateGroupMember(conversationId, userId, body);
    await reload(conversationId).catch(() => {});
  }

  async function removeMember(conversationId: string, userId: string) {
    await api.removeGroupMember(conversationId, userId);
    await reload(conversationId).catch(() => {});
  }

  async function leaveGroup(conversationId: string) {
    leaving.add(conversationId);
    try {
      await api.removeGroupMember(conversationId, useAuthStore().user?.id ?? "");
      removed(conversationId);
    } finally {
      leaving.delete(conversationId);
    }
  }

  /** 删好友后私聊改为不能发送，重新成为好友后改回。 */
  function setCanSend(conversationId: string, canSend: boolean) {
    const current = conversations.value.find(item => item.id === conversationId);
    if (current) current.canSend = canSend;
  }

  return {
    status,
    conversations,
    lastOpenedId,
    freshDetail,
    lastRemoved,
    kickedIds,
    totalUnread,
    refresh,
    openDirect,
    createGroup,
    receive,
    markRead,
    readElsewhere,
    added,
    setCanSend,
    reload,
    updated,
    removed,
    renameGroup,
    inviteMembers,
    updateMember,
    removeMember,
    leaveGroup,
    applyRecall,
  };
});
