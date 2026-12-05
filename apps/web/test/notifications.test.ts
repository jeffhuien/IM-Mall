import type { ConversationSummary, Notification } from "@im-mall/api-client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import AppShell from "../src/components/AppShell.vue";
import NotificationPanel from "../src/components/NotificationPanel.vue";
import { notificationText } from "../src/composables/notifications";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useNotificationsStore } from "../src/stores/notifications";
import { useSocketStore } from "../src/stores/socket";

const { api } = vi.hoisted(() => ({
  api: {
    getFeatures: vi.fn(),
    getUnreadNotificationCount: vi.fn(),
    listNotifications: vi.fn(),
    markNotificationRead: vi.fn(),
    markAllNotificationsRead: vi.fn(),
    listFriends: vi.fn(),
    pendingRequestCount: vi.fn(),
  },
}));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  ...api,
}));

const ALICE = { id: "u-alice", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false };

function notification(id: string, overrides: Partial<Notification> = {}): Notification {
  return {
    id,
    type: "group_invited",
    conversation: { id: "g1", title: "周末爬山" },
    actor: ALICE,
    message: null,
    createdAt: new Date().toISOString().replace("Z", "000Z"),
    readAt: null,
    ...overrides,
  };
}

const mention = (id: string, recalled = false) => notification(id, { type: "mention", message: { id: "m5", seq: 5, preview: recalled ? "" : "@Bob 下午几点？", recalled } });

function conversation(id: string): ConversationSummary {
  return {
    id,
    type: "group",
    title: "周末爬山",
    peer: null,
    memberCount: 3,
    lastSeq: 9,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-01-01T00:00:00.000000Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
  };
}

function router() {
  return createRouter({ history: createMemoryHistory(), routes: [{ path: "/:all(.*)", component: { render: () => null } }] });
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("notificationText", () => {
  it("各类型的文字；群名为空显示“群聊”；@ 撤回后不显示预览", () => {
    const texts = (["group_invited", "group_removed", "group_admin_set", "group_admin_unset", "group_owner_transferred", "group_muted", "group_unmuted"] as const).map(type =>
      notificationText(notification("n", { type })),
    );
    expect(texts).toEqual([
      "Alice 邀请你加入了「周末爬山」",
      "Alice 将你移出了「周末爬山」",
      "Alice 将你设为了「周末爬山」的管理员",
      "Alice 取消了你的「周末爬山」管理员",
      "Alice 将「周末爬山」的群主转让给了你",
      "Alice 在「周末爬山」中将你禁言",
      "Alice 解除了你在「周末爬山」中的禁言",
    ]);
    expect(notificationText(mention("n"))).toBe("Alice 在「周末爬山」中 @了你：@Bob 下午几点？");
    expect(notificationText(mention("n", true))).toBe("Alice 在「周末爬山」中 @了你（消息已撤回）");
    expect(notificationText(notification("n", { conversation: { id: "g1", title: null } }))).toBe("Alice 邀请你加入了「群聊」");
  });
});

describe("通知 store", () => {
  it("功能关闭时不请求通知接口；打开时取未读数", async () => {
    const store = useNotificationsStore();
    api.getFeatures.mockResolvedValueOnce({ notifications: false });
    await store.refresh();
    expect(store.enabled).toBe(false);
    expect(api.getUnreadNotificationCount).not.toHaveBeenCalled();

    api.getFeatures.mockResolvedValueOnce({ notifications: true });
    api.getUnreadNotificationCount.mockResolvedValueOnce({ count: 4 });
    await store.refresh();
    expect(store.enabled).toBe(true);
    expect(store.unreadCount).toBe(4);
  });

  it("实时新通知插到顶部；别处已读时同步", async () => {
    const store = useNotificationsStore();
    api.listNotifications.mockResolvedValueOnce({ rows: [notification("n1")], nextCursor: null, hasMore: false });
    await store.loadFirst();
    store.received(notification("n2"), 2);
    store.received(notification("n2"), 2); // 重复的不再插入
    expect(store.items.map(n => n.id)).toEqual(["n2", "n1"]);
    expect(store.unreadCount).toBe(2);

    store.readElsewhere(["n1"], 1);
    expect(store.items.map(n => !!n.readAt)).toEqual([false, true]);
    store.readElsewhere(null, 0);
    expect(store.items.every(n => n.readAt)).toBe(true);
    expect(store.unreadCount).toBe(0);
  });
});

async function mountPanel(rows: Notification[], conversations = [conversation("g1")]) {
  const store = useNotificationsStore();
  store.enabled = true;
  store.unreadCount = rows.filter(n => !n.readAt).length;
  useConversationsStore().conversations = conversations;
  api.listNotifications.mockResolvedValue({ rows, nextCursor: null, hasMore: false });
  // 逐条已读后服务端返回的未读数：store 已在本地减一。
  api.markNotificationRead.mockImplementation(async () => ({ unreadCount: store.unreadCount }));
  api.markAllNotificationsRead.mockResolvedValue({ unreadCount: 0 });
  const r = router();
  await r.push("/friends");
  mount(NotificationPanel, { global: { plugins: [r] }, attachTo: document.body });
  store.panelOpen = true;
  await flushPromises();
  return { store, router: r };
}

const itemButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="通知列表"] li button'));

describe("通知面板", () => {
  it("打开时加载列表；点 @ 通知标为已读、打开群聊并记下要定位的消息", async () => {
    const { store, router: r } = await mountPanel([mention("n1"), notification("n2", { readAt: "2026-01-01T00:00:00.000000Z" })]);
    expect(itemButtons().map(b => b.textContent!.includes("@了你"))).toEqual([true, false]);
    expect(document.querySelectorAll('[aria-label="未读"]')).toHaveLength(1);

    itemButtons()[0]!.click();
    await flushPromises();
    expect(api.markNotificationRead).toHaveBeenCalledWith("n1");
    expect(r.currentRoute.value.fullPath).toBe("/?c=g1");
    expect(store.jumpTarget).toEqual({ conversationId: "g1", messageId: "m5", seq: 5 });
    expect(store.panelOpen).toBe(false);
  });

  it("已不在群里时只提示，不跳转；全部已读", async () => {
    const { store, router: r } = await mountPanel([notification("n1", { type: "group_removed" }), notification("n2")], []);
    itemButtons()[0]!.click();
    await flushPromises();
    expect(r.currentRoute.value.fullPath).toBe("/friends");
    expect(document.body.textContent).toContain("你已不在这个群聊中");

    Array.from(document.querySelectorAll("button"))
      .find(b => b.textContent!.includes("全部已读"))!
      .click();
    await flushPromises();
    expect(api.markAllNotificationsRead).toHaveBeenCalled();
    expect(store.items.every(n => n.readAt)).toBe(true);
    expect(store.unreadCount).toBe(0);
  });
});

async function mountShell(enabled: boolean) {
  const auth = useAuthStore();
  auth.user = { ...ALICE, email: null };
  auth.status = "authenticated";
  vi.spyOn(useSocketStore(), "connect").mockImplementation(() => {});
  api.getFeatures.mockResolvedValue({ notifications: enabled });
  api.getUnreadNotificationCount.mockResolvedValue({ count: 3 });
  api.listFriends.mockResolvedValue({ rows: [] });
  api.pendingRequestCount.mockResolvedValue({ count: 0 });
  const r = router();
  await r.push("/");
  mount(AppShell, { global: { plugins: [r] }, attachTo: document.body });
  await flushPromises();
}

describe("导航上的通知入口", () => {
  it("通知关闭时不显示铃铛", async () => {
    await mountShell(false);
    expect(document.querySelector('button[title="通知"]')).toBeNull();
  });

  it("打开时显示铃铛与未读数，点击打开面板", async () => {
    await mountShell(true);
    const bell = document.querySelector<HTMLButtonElement>('button[title="通知"]')!;
    expect(bell.getAttribute("aria-label")).toBe("通知，3 条未读");
    api.listNotifications.mockResolvedValue({ rows: [notification("n1")], nextCursor: null, hasMore: false });
    bell.click();
    await flushPromises();
    expect(useNotificationsStore().panelOpen).toBe(true);
    expect(itemButtons()).toHaveLength(1);
  });
});
