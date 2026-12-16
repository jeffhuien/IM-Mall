// 会话列表，对应 apps/web/src/stores/conversations.ts：排序、最后一条消息的摘要、未读数、实时更新。
// 包含会话列表、已读、撤回对摘要的影响，以及建群和群管理。
import * as api from "@im-mall/api-client";
import type { ConversationDetail, ConversationMember, ConversationSummary, MemberUpdate, Message, ReadState } from "@im-mall/api-client";
import { create } from "zustand";
import { messagePreview, newestFirst, summaryOfDetail } from "../conversation";
import { registerStoreReset } from "../platform";
import { useAuthStore } from "./auth";
import { useMessagesStore } from "./messages";

type ConversationsState = {
  status: "idle" | "loading" | "ready" | "error";
  conversations: ConversationSummary[];
  /** 被移出的群聊：留在列表中只读，刷新后服务端不再返回它时消失；重新被邀请后恢复。 */
  kickedIds: string[];
  /** 拉取会话列表。已加载过时刷新期间保留旧数据；并发调用共用同一次请求；失败时抛错交给调用方。 */
  refresh: () => Promise<void>;
  /** 最近一次重新拉取到的会话详情（群名、成员、角色、禁言有变化之后）：群资料页据此刷新成员列表。 */
  freshDetail: ConversationDetail | null;
  /** 刚打开、还没有消息的私聊：不进会话列表，只让聊天页能打开它；发出第一条消息后由列表接管。 */
  emptyDirect: ConversationSummary | null;
  /** 创建或获取与某人的私聊。私聊有消息后才出现在列表中；失败时抛错交给调用方。 */
  openDirect: (userId: string) => Promise<ConversationSummary>;
  /** 建群并加入会话列表，返回新群的详情；失败时抛错交给调用方。 */
  createGroup: (title: string, memberIds: string[]) => Promise<ConversationDetail>;
  /** 修改群名（群主、管理员），成功后更新列表与 freshDetail。 */
  renameGroup: (conversationId: string, title: string) => Promise<void>;
  /** 邀请好友入群，返回本次新加入的成员；成功后重新拉取群详情。 */
  inviteMembers: (conversationId: string, userIds: string[]) => Promise<ConversationMember[]>;
  /** 禁言、解除禁言、设置或取消管理员、转让群主；成功后重新拉取群详情。失败时抛错交给调用方。 */
  updateMember: (conversationId: string, userId: string, body: MemberUpdate) => Promise<void>;
  /** 把成员移出群聊；成功后重新拉取群详情。失败时抛错交给调用方。 */
  removeMember: (conversationId: string, userId: string) => Promise<void>;
  /** 退出群聊：成功后从列表移除。群主须先转让（服务端返回 409000）。 */
  leaveGroup: (conversationId: string) => Promise<void>;
  /** 新消息（实时事件）：更新摘要、未读数、“[有人@我]”并排到最前。列表里没有这个会话时重新拉取列表。 */
  receive: (message: Message) => void;
  /** 被拉进新群聊（实时事件 conversation.created），也可能是被移出后重新被邀请。 */
  added: (summary: ConversationSummary) => void;
  /** 群名、成员、角色或禁言有变化（实时事件 conversation.updated）：重新拉取这个会话。 */
  updated: (conversationId: string) => void;
  /** 被移出群聊（实时事件 conversation.removed）：留在列表中只读。 */
  removed: (conversationId: string) => void;
  /**
   * 消息被撤回（实时事件或自己撤回成功）：是最近一条时把摘要改为撤回形态，未读数不变。
   * 撤回的是未读消息、且正显示“[有人@我]”时，重新获取摘要：撤回的载荷不带 mentions，不知道它原来是否提及了我。
   */
  applyRecall: (message: Message) => void;
  /** 自己在别的设备上读过了（实时事件 conversation.read）。 */
  readElsewhere: (state: ReadState) => void;
  /** 标为已读到最新一条。先清掉本地的未读与“[有人@我]”；请求失败时不提示，下次刷新列表会恢复成服务端的值。 */
  markRead: (conversationId: string) => void;
  /** 删好友后私聊改为不能发送，重新成为好友后改回。 */
  setCanSend: (conversationId: string, canSend: boolean) => void;
};

const initialState = (): Pick<ConversationsState, "status" | "conversations" | "kickedIds" | "freshDetail" | "emptyDirect"> => ({
  status: "idle",
  conversations: [],
  kickedIds: [],
  freshDetail: null,
  emptyDirect: null,
});

/** 聊天页用的会话：列表里有就用列表的，否则是刚打开的空私聊。 */
export const selectChatConversation = (id: string) => (state: ConversationsState) => state.conversations.find(item => item.id === id) ?? (state.emptyDirect?.id === id ? state.emptyDirect : undefined);

/** “消息”标签上的角标：全部会话的未读数之和。 */
export const selectTotalUnread = (state: ConversationsState) => state.conversations.reduce((sum, item) => sum + item.unreadCount, 0);

export const useConversationsStore = create<ConversationsState>()((set, get) => {
  let refreshing: Promise<void> | null = null;
  /** 退出登录时加一：旧账号还在途中的请求返回后丢弃，不写进新账号的列表。 */
  let generation = 0;
  /** 正在退出的群聊：退出请求返回之前，conversation.removed 事件可能先到，据此判断不是被移出。 */
  const leaving = new Set<string>();

  /** 新增或替换一个会话，并重新排序。 */
  function upsert(summary: ConversationSummary) {
    set(state => ({ conversations: [...state.conversations.filter(item => item.id !== summary.id), summary].toSorted(newestFirst) }));
  }

  function patch(conversationId: string, changes: Partial<ConversationSummary>) {
    set(state => ({ conversations: state.conversations.map(item => (item.id === conversationId ? { ...item, ...changes } : item)) }));
  }

  function restoreKicked(conversationId: string) {
    if (!get().kickedIds.includes(conversationId)) return;
    set(state => ({ kickedIds: state.kickedIds.filter(id => id !== conversationId) }));
    useMessagesStore.getState().forget(conversationId);
  }

  /** 重新拉取一个会话：更新列表中的摘要，并通过 freshDetail 交给群资料页。不是成员（404000）时按被移出处理。 */
  async function reload(conversationId: string) {
    const started = generation;
    try {
      const detail = await api.getConversation(conversationId);
      if (started !== generation) return;
      restoreKicked(conversationId);
      if (detail.type === "group" || detail.lastSeq > 0) upsert(summaryOfDetail(detail));
      set({ freshDetail: detail });
    } catch (error) {
      if (started === generation && error instanceof api.ApiError && error.code === api.ErrorCode.NOT_FOUND) get().removed(conversationId);
      throw error;
    }
  }

  registerStoreReset(() => {
    generation++;
    refreshing = null;
    leaving.clear();
    set(initialState());
  });

  return {
    ...initialState(),

    refresh() {
      refreshing ??= (async () => {
        const started = generation;
        if (get().status !== "ready") set({ status: "loading" });
        try {
          const rows = await api.listConversations();
          if (started !== generation) return;
          // 服务端又返回了的（重新被邀请）不再只读；其余被移出的群聊保留。
          for (const row of rows) restoreKicked(row.id);
          const kicked = get().kickedIds;
          const kept = get().conversations.filter(item => kicked.includes(item.id));
          set({ conversations: [...rows, ...kept].toSorted(newestFirst), kickedIds: kicked, status: "ready" });
        } catch (error) {
          if (started !== generation) return;
          if (get().status !== "ready") set({ status: "error" });
          throw error;
        }
      })().finally(() => {
        refreshing = null;
      });
      return refreshing;
    },

    async openDirect(userId) {
      const detail = await api.createDirect(userId);
      const summary = summaryOfDetail(detail);
      if (detail.lastSeq > 0) upsert(summary);
      else set({ emptyDirect: summary });
      return summary;
    },

    async createGroup(title, memberIds) {
      const detail = await api.createGroup(title, memberIds);
      upsert(summaryOfDetail(detail));
      return detail;
    },

    async renameGroup(conversationId, title) {
      const detail = await api.renameGroup(conversationId, title);
      upsert(summaryOfDetail(detail));
      set({ freshDetail: detail });
    },

    async inviteMembers(conversationId, userIds) {
      const joined = await api.addGroupMembers(conversationId, userIds);
      await reload(conversationId).catch(() => {});
      return joined;
    },

    async updateMember(conversationId, userId, body) {
      await api.updateGroupMember(conversationId, userId, body);
      await reload(conversationId).catch(() => {});
    },

    async removeMember(conversationId, userId) {
      await api.removeGroupMember(conversationId, userId);
      await reload(conversationId).catch(() => {});
    },

    async leaveGroup(conversationId) {
      leaving.add(conversationId);
      try {
        await api.removeGroupMember(conversationId, useAuthStore.getState().user?.id ?? "");
        get().removed(conversationId);
      } finally {
        leaving.delete(conversationId);
      }
    },

    receive(message) {
      const current = get().conversations.find(item => item.id === message.conversationId);
      if (!current) {
        // 私聊的第一条消息、别的设备新建的群聊，都靠这条规则出现在列表中。
        get()
          .refresh()
          .catch(() => {});
        return;
      }
      if (message.seq <= current.lastSeq) return;
      const me = useAuthStore.getState().user?.id;
      // 自己发的消息：服务端已把自己的已读位置推进到这条，未读清零。
      const mine = message.sender.id === me;
      upsert({
        ...current,
        unreadCount: mine ? 0 : current.unreadCount + 1,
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
    },

    applyRecall(message) {
      const current = get().conversations.find(item => item.id === message.conversationId);
      if (current?.mentionedMe && message.seq > current.lastSeq - current.unreadCount) {
        const started = generation;
        api
          .getConversation(current.id)
          .then(detail => {
            if (started === generation) patch(current.id, { mentionedMe: detail.mentionedMe });
          })
          .catch(() => {});
      }
      const last = current?.lastMessage;
      if (!current || !last || last.seq !== message.seq || !message.recall) return;
      upsert({ ...current, lastMessage: { ...last, content: "", recalledBy: message.recall.by.id, recalledByName: message.recall.by.displayName } });
    },

    added(summary) {
      restoreKicked(summary.id);
      upsert(summary);
    },

    updated(conversationId) {
      reload(conversationId).catch(() => {});
    },

    removed(conversationId) {
      // 自己退出：直接从列表移除，不是“被移出”。
      if (leaving.has(conversationId)) {
        set(state => ({ conversations: state.conversations.filter(item => item.id !== conversationId) }));
        useMessagesStore.getState().forget(conversationId);
        return;
      }
      if (get().kickedIds.includes(conversationId)) return;
      set(state => ({ kickedIds: [...state.kickedIds, conversationId] }));
      patch(conversationId, { canSend: false, unreadCount: 0 });
      useMessagesStore.getState().freeze(conversationId);
    },

    readElsewhere(state) {
      const current = get().conversations.find(item => item.id === state.conversationId);
      if (!current) return;
      // 按本地的 lastSeq 计算：事件发出之后可能又来了新消息。
      const unreadCount = Math.max(0, current.lastSeq - state.lastReadSeq);
      // 读到了最新一条：其中的提及都已读过。没读完时保留，以服务端下次返回的为准。
      patch(state.conversationId, unreadCount === 0 ? { unreadCount, mentionedMe: false } : { unreadCount });
    },

    markRead(conversationId) {
      const current = get().conversations.find(item => item.id === conversationId);
      if (!current?.unreadCount || get().kickedIds.includes(conversationId)) return;
      patch(conversationId, { unreadCount: 0, mentionedMe: false });
      api.markRead(conversationId, current.lastSeq).catch(() => {});
    },

    setCanSend(conversationId, canSend) {
      patch(conversationId, { canSend });
    },
  };
});
