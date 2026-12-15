// 通知的显示文字与 notifications store。
import type { Notification, NotificationType } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  getFeatures: vi.fn(),
  getUnreadNotificationCount: vi.fn(),
  listNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { mentionPreview, notificationAction, notificationText } from "../src/notifications";
import { resetAllStores } from "../src/platform";
import { useAiStore } from "../src/stores/ai";
import { useNotificationsStore } from "../src/stores/notifications";

const store = () => useNotificationsStore.getState();

const notification = (id: string, extra: Partial<Notification> = {}): Notification => ({
  id,
  type: "group_invited",
  conversation: { id: "g1", title: "周末爬山" },
  actor: { id: "u1", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false },
  message: null,
  createdAt: "2026-01-01T00:00:00Z",
  readAt: null,
  ...extra,
});
const page = (rows: Notification[], nextCursor: string | null = null) => ({ rows, nextCursor, hasMore: nextCursor !== null });

beforeEach(() => {
  vi.mocked(api.getFeatures).mockReset().mockResolvedValue({ notifications: true, aiAssistant: null });
  vi.mocked(api.getUnreadNotificationCount).mockReset().mockResolvedValue({ count: 0 });
  vi.mocked(api.listNotifications).mockReset().mockResolvedValue(page([]));
  vi.mocked(api.markNotificationRead).mockReset().mockResolvedValue({ unreadCount: 0 });
  vi.mocked(api.markAllNotificationsRead).mockReset().mockResolvedValue({ unreadCount: 0 });
  resetAllStores();
});

describe("通知文字（与 Web 端相同）", () => {
  const cases: [NotificationType, string][] = [
    ["group_invited", "Alice 邀请你加入了「周末爬山」"],
    ["group_removed", "Alice 将你移出了「周末爬山」"],
    ["group_admin_set", "Alice 将你设为了「周末爬山」的管理员"],
    ["group_admin_unset", "Alice 取消了你的「周末爬山」管理员"],
    ["group_owner_transferred", "Alice 将「周末爬山」的群主转让给了你"],
    ["group_muted", "Alice 在「周末爬山」中将你禁言"],
    ["group_unmuted", "Alice 解除了你在「周末爬山」中的禁言"],
  ];
  it.each(cases)("%s", (type, text) => {
    expect(notificationText(notification("n", { type }))).toBe(text);
  });

  it("@ 提及显示预览；撤回后不显示内容；群名为空时显示“群聊”", () => {
    const message = { id: "m1", seq: 1, preview: "@Bob 几点出发？", recalled: false };
    expect(notificationText(notification("n", { type: "mention", message }))).toBe("Alice 在「周末爬山」中 @了你：@Bob 几点出发？");
    expect(notificationText(notification("n", { type: "mention", message: { ...message, preview: "", recalled: true } }))).toBe("Alice 在「周末爬山」中 @了你（消息已撤回）");
    expect(notificationText(notification("n", { conversation: { id: "g1", title: null } }))).toBe("Alice 邀请你加入了「群聊」");
  });
});

describe("通知正文与预览（页面把名字、正文、预览分开显示）", () => {
  const message = { id: "m1", seq: 1, preview: "@Bob 几点出发？", recalled: false };

  it("正文不含名字和预览；只有未撤回的 @ 通知有预览", () => {
    const mention = notification("n", { type: "mention", message });
    expect(notificationAction(mention)).toBe("在「周末爬山」中 @了你");
    expect(mentionPreview(mention)).toBe("@Bob 几点出发？");
    expect(mentionPreview(notification("n", { type: "mention", message: { ...message, recalled: true } }))).toBe("");
    expect(mentionPreview(notification("n"))).toBe("");
  });
});

describe("refresh", () => {
  it("启用时读取未读数，同时更新 AI 助手开关；没打开过列表时不请求列表", async () => {
    vi.mocked(api.getFeatures).mockResolvedValue({ notifications: true, aiAssistant: { userId: "bot-1" } });
    vi.mocked(api.getUnreadNotificationCount).mockResolvedValue({ count: 3 });
    await store().refresh();
    expect(store()).toMatchObject({ enabled: true, unreadCount: 3 });
    expect(useAiStore.getState().assistantId).toBe("bot-1");
    expect(api.listNotifications).not.toHaveBeenCalled();
  });

  it("列表加载过时重新加载第一页", async () => {
    useNotificationsStore.setState({ loaded: true, items: [notification("old")] });
    vi.mocked(api.listNotifications).mockResolvedValue(page([notification("new"), notification("old")]));
    await store().refresh();
    expect(api.listNotifications).toHaveBeenCalledWith({ limit: 20 });
    expect(store().items.map(n => n.id)).toEqual(["new", "old"]);
  });

  it("未启用时不请求通知接口；开关读取失败时保持原样、不抛错", async () => {
    vi.mocked(api.getFeatures).mockResolvedValue({ notifications: false, aiAssistant: null });
    await store().refresh();
    expect(store().enabled).toBe(false);
    expect(api.getUnreadNotificationCount).not.toHaveBeenCalled();

    useNotificationsStore.setState({ enabled: true, unreadCount: 2 });
    vi.mocked(api.getFeatures).mockRejectedValue(new Error("offline"));
    await store().refresh();
    expect(store()).toMatchObject({ enabled: true, unreadCount: 2 });
  });
});

describe("分页", () => {
  it("按游标加载下一页并追加，跳过已有的；没有下一页时不再请求", async () => {
    vi.mocked(api.listNotifications)
      .mockResolvedValueOnce(page([notification("n3"), notification("n2")], "n2"))
      .mockResolvedValueOnce(page([notification("n2"), notification("n1")]));
    await store().loadFirst();
    await store().loadMore();
    expect(api.listNotifications).toHaveBeenLastCalledWith({ cursor: "n2", limit: 20 });
    expect(store().items.map(n => n.id)).toEqual(["n3", "n2", "n1"]);
    await store().loadMore();
    expect(api.listNotifications).toHaveBeenCalledTimes(2);
  });

  it("加载失败抛给调用方，loading 复位", async () => {
    vi.mocked(api.listNotifications).mockRejectedValue(new Error("offline"));
    await expect(store().loadFirst()).rejects.toThrow("offline");
    expect(store()).toMatchObject({ loading: false, loaded: false });
  });
});

const unreadIds = () =>
  store()
    .items.filter(n => !n.readAt)
    .map(n => n.id);

describe("已读", () => {
  beforeEach(() => useNotificationsStore.setState({ loaded: true, unreadCount: 2, items: [notification("a"), notification("b")] }));
  it("markRead：立即标记并减 1，之后以服务端的未读数为准；已读的不再请求", async () => {
    vi.mocked(api.markNotificationRead).mockResolvedValue({ unreadCount: 5 });
    const done = store().markRead("a");
    expect(store().unreadCount).toBe(1);
    expect(unreadIds()).toEqual(["b"]);
    await done;
    expect(api.markNotificationRead).toHaveBeenCalledWith("a");
    expect(store().unreadCount).toBe(5);
    await store().markRead("a");
    expect(api.markNotificationRead).toHaveBeenCalledTimes(1);
  });

  it("markAllRead：全部已读、未读数为 0；请求失败时不抛错", async () => {
    vi.mocked(api.markAllNotificationsRead).mockRejectedValue(new Error("offline"));
    await store().markAllRead();
    expect(store().unreadCount).toBe(0);
    expect(unreadIds()).toEqual([]);
  });

  it("别处已读（notification.read）：指定 id 或全部（null）", () => {
    store().readElsewhere(["b"], 1);
    expect(unreadIds()).toEqual(["a"]);
    expect(store().unreadCount).toBe(1);
    store().readElsewhere(null, 0);
    expect(unreadIds()).toEqual([]);
  });
});

describe("实时与重置", () => {
  it("新通知插到顶部，重复的不插；列表没加载过时只更新未读数", () => {
    store().received(notification("n1"), 1);
    expect(store()).toMatchObject({ unreadCount: 1, items: [] });
    useNotificationsStore.setState({ loaded: true, items: [notification("n1")] });
    store().received(notification("n2"), 2);
    store().received(notification("n2"), 2);
    expect(store().items.map(n => n.id)).toEqual(["n2", "n1"]);
  });

  it("退出登录后清空；旧账号还在途中的请求返回后丢弃", async () => {
    const { promise, resolve: finish } = Promise.withResolvers<ReturnType<typeof page>>();
    vi.mocked(api.listNotifications).mockReturnValue(promise);
    useNotificationsStore.setState({ enabled: true, unreadCount: 3 });
    store().setJumpTarget({ conversationId: "g1", messageId: "m1", seq: 1 });
    const loading = store().loadFirst();
    resetAllStores();
    finish(page([notification("old")]));
    await loading;
    expect(store()).toMatchObject({ enabled: false, unreadCount: 0, items: [], loaded: false, loading: false, jumpTarget: null });
  });
});
