// 通知中心，对应 apps/web/src/stores/notifications.ts（docs/design/P3-04 第 6 节）：功能开关、未读数、列表与分页、已读、实时事件。
// 通知不可用（QUEUE_ENABLED=false）时 enabled 为 false，不请求通知接口，界面不显示入口。
import * as api from "@im-mall/api-client";
import type { Notification } from "@im-mall/api-client";
import { create } from "zustand";
import { registerStoreReset } from "../platform";
import { useAiStore } from "./ai";

const PAGE_SIZE = 20;

/** 点了 @ 通知后要定位的消息：聊天页打开会话后据此向上加载并滚动过去。 */
export type JumpTarget = { conversationId: string; messageId: string; seq: number };

type NotificationsState = {
  enabled: boolean;
  unreadCount: number;
  items: Notification[];
  nextCursor: string | null;
  hasMore: boolean;
  /** 列表是否已加载过第一页：通知中心页第一次打开时才加载。 */
  loaded: boolean;
  loading: boolean;
  jumpTarget: JumpTarget | null;
  /** 每次连上实时连接时调用：先确认功能开关，再取未读数；列表加载过时重新加载第一页。不会抛错。 */
  refresh: () => Promise<void>;
  /** 加载第一页。失败时抛错交给调用方。 */
  loadFirst: () => Promise<void>;
  /** 按游标加载下一页。失败时抛错交给调用方。 */
  loadMore: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  /** 实时事件 notification.created：未读数以服务端为准；列表加载过时插到顶部。 */
  received: (notification: Notification, unreadCount: number) => void;
  /** 实时事件 notification.read：别的设备、会话已读联动。ids 为 null 表示全部已读。 */
  readElsewhere: (ids: string[] | null, unreadCount: number) => void;
  setJumpTarget: (target: JumpTarget | null) => void;
};

const initialState = (): Pick<NotificationsState, "enabled" | "unreadCount" | "items" | "nextCursor" | "hasMore" | "loaded" | "loading" | "jumpTarget"> => ({
  enabled: false,
  unreadCount: 0,
  items: [],
  nextCursor: null,
  hasMore: false,
  loaded: false,
  loading: false,
  jumpTarget: null,
});

export const useNotificationsStore = create<NotificationsState>()((set, get) => {
  /** 退出登录时加一：旧账号还在途中的请求返回后丢弃，不写进新账号的状态。 */
  let generation = 0;

  registerStoreReset(() => {
    generation++;
    set(initialState());
  });

  function setRead(ids: string[] | null) {
    const now = new Date().toISOString();
    set(state => ({ items: state.items.map(n => (!n.readAt && (ids === null || ids.includes(n.id)) ? { ...n, readAt: now } : n)) }));
  }

  /** 加载一页：列表请求同时只记一个 loading 状态。 */
  async function load(cursor: string | null) {
    const started = generation;
    set({ loading: true });
    try {
      const page = await api.listNotifications(cursor ? { cursor, limit: PAGE_SIZE } : { limit: PAGE_SIZE });
      if (started !== generation) return;
      set(state => {
        const known = new Set(state.items.map(n => n.id));
        const items = cursor ? [...state.items, ...page.rows.filter(n => !known.has(n.id))] : page.rows;
        return { items, nextCursor: page.nextCursor, hasMore: page.hasMore, loaded: true };
      });
    } finally {
      if (started === generation) set({ loading: false });
    }
  }

  /** 标为已读的请求返回后，以服务端的未读数为准。失败时不提示：下次刷新会恢复成服务端的值。 */
  async function syncRead(request: () => Promise<{ unreadCount: number }>) {
    const started = generation;
    try {
      const { unreadCount } = await request();
      if (started === generation) set({ unreadCount });
    } catch {
      // 保持本地结果。
    }
  }

  return {
    ...initialState(),

    async refresh() {
      const started = generation;
      try {
        const features = await api.getFeatures();
        if (started !== generation) return;
        // AI 助手的开关也在这个接口里。
        useAiStore.getState().applyFeatures(features);
        set({ enabled: features.notifications });
        if (!features.notifications) return;
        const { count } = await api.getUnreadNotificationCount();
        if (started !== generation) return;
        set({ unreadCount: count });
        if (get().loaded) await get().loadFirst();
      } catch {
        // 拿不到就保持原样，下次连上时再试。
      }
    },

    loadFirst: () => load(null),

    async loadMore() {
      const { loading, hasMore, nextCursor } = get();
      if (loading || !hasMore || !nextCursor) return;
      await load(nextCursor);
    },

    async markRead(id) {
      const target = get().items.find(n => n.id === id);
      if (!target || target.readAt) return;
      setRead([id]);
      set(state => ({ unreadCount: Math.max(0, state.unreadCount - 1) }));
      await syncRead(() => api.markNotificationRead(id));
    },

    async markAllRead() {
      setRead(null);
      set({ unreadCount: 0 });
      await syncRead(() => api.markAllNotificationsRead());
    },

    received(notification, unreadCount) {
      set(state => ({
        unreadCount,
        items: state.loaded && !state.items.some(n => n.id === notification.id) ? [notification, ...state.items] : state.items,
      }));
    },

    readElsewhere(ids, unreadCount) {
      setRead(ids);
      set({ unreadCount });
    },

    setJumpTarget: jumpTarget => set({ jumpTarget }),
  };
});
