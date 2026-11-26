import * as api from "@im-mall/api-client";
import type { Notification } from "@im-mall/api-client";

const PAGE_SIZE = 20;

/**
 * 通知中心（docs/design/P3-04 第 6 节）：功能开关、未读数、已加载的列表与分页、已读，以及实时事件。
 * 通知不可用（QUEUE_ENABLED=false）时 enabled 为 false，不请求通知接口，界面不显示入口。
 */
export const useNotificationsStore = defineStore("notifications", () => {
  const enabled = ref(false);
  const unreadCount = ref(0);
  const items = ref<Notification[]>([]);
  const nextCursor = ref<string | null>(null);
  const hasMore = ref(false);
  /** 列表是否已加载过第一页：面板第一次打开时才加载。 */
  const loaded = ref(false);
  const loading = ref(false);
  const panelOpen = ref(false);
  /**
   * 点了 @ 通知后要定位的消息：聊天页打开会话后据此向上加载并滚动过去，处理完清空（Q2）。
   */
  const jumpTarget = shallowRef<{ conversationId: string; messageId: string; seq: number } | null>(null);

  /** 进入应用、重连时调用：先确认功能开关，再取未读数；面板开着时重新加载第一页。 */
  async function refresh() {
    try {
      const features = await api.getFeatures();
      // AI 助手的开关也在这个接口里（docs/design/P3-06 第 5 节）。
      useAiStore().applyFeatures(features);
      enabled.value = features.notifications;
      if (!enabled.value) return;
      unreadCount.value = (await api.getUnreadNotificationCount()).count;
      if (panelOpen.value || loaded.value) await loadFirst();
    } catch {
      // 拿不到就保持原样，下次重连或刷新再试。
    }
  }

  async function loadFirst() {
    loading.value = true;
    try {
      const page = await api.listNotifications({ limit: PAGE_SIZE });
      items.value = page.rows;
      nextCursor.value = page.nextCursor;
      hasMore.value = page.hasMore;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  async function loadMore() {
    if (loading.value || !hasMore.value || !nextCursor.value) return;
    loading.value = true;
    try {
      const page = await api.listNotifications({ cursor: nextCursor.value, limit: PAGE_SIZE });
      const known = new Set(items.value.map(n => n.id));
      items.value.push(...page.rows.filter(n => !known.has(n.id)));
      nextCursor.value = page.nextCursor;
      hasMore.value = page.hasMore;
    } finally {
      loading.value = false;
    }
  }

  function setRead(ids: string[] | null) {
    const now = new Date().toISOString();
    for (const n of items.value) if (!n.readAt && (ids === null || ids.includes(n.id))) n.readAt = now;
  }

  async function markRead(id: string) {
    const target = items.value.find(n => n.id === id);
    if (!target || target.readAt) return;
    setRead([id]);
    unreadCount.value = Math.max(0, unreadCount.value - 1);
    try {
      unreadCount.value = (await api.markNotificationRead(id)).unreadCount;
    } catch {
      // 失败时不提示：下次刷新会恢复成服务端的值。
    }
  }

  async function markAllRead() {
    setRead(null);
    unreadCount.value = 0;
    try {
      unreadCount.value = (await api.markAllNotificationsRead()).unreadCount;
    } catch {
      // 同上。
    }
  }

  /** 实时事件 notification.created：未读数以服务端为准；列表加载过时插到顶部。 */
  function received(notification: Notification, count: number) {
    unreadCount.value = count;
    if (loaded.value && !items.value.some(n => n.id === notification.id)) items.value.unshift(notification);
  }

  /** 实时事件 notification.read：别的标签页、会话已读联动（P3-04 5.2 节）。 */
  function readElsewhere(ids: string[] | null, count: number) {
    setRead(ids);
    unreadCount.value = count;
  }

  return { enabled, unreadCount, items, hasMore, loaded, loading, panelOpen, jumpTarget, refresh, loadFirst, loadMore, markRead, markAllRead, received, readElsewhere };
});
