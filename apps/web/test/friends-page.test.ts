import type { FriendRequest, UserSearchResult } from "@im-mall/api-client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import FriendsPage from "../src/pages/friends.vue";
import { useAuthStore } from "../src/stores/auth";
import { useFriendsStore } from "../src/stores/friends";

const T = new Date().toISOString();

// 好友状态用真实的 friends store，只替换底层接口函数，覆盖页面与 store 的配合。
const { ALICE, mocks } = vi.hoisted(() => ({
  ALICE: { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false },
  mocks: {
    api: {
      searchUsers: vi.fn(),
      listFriends: vi.fn(),
      removeFriend: vi.fn(),
      listRequests: vi.fn(),
      pendingCount: vi.fn(),
      sendRequest: vi.fn(),
      handleRequest: vi.fn(),
      listConversations: vi.fn(),
      getConversation: vi.fn(),
    },
  },
}));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  searchUsers: mocks.api.searchUsers,
  listFriends: mocks.api.listFriends,
  removeFriend: mocks.api.removeFriend,
  listFriendRequests: mocks.api.listRequests,
  pendingRequestCount: mocks.api.pendingCount,
  sendFriendRequest: mocks.api.sendRequest,
  handleFriendRequest: mocks.api.handleRequest,
  listConversations: mocks.api.listConversations,
  getConversation: mocks.api.getConversation,
  //“可能认识的人”读取演示账号，测试中不需要
  listDemoAccounts: () => Promise.reject(new Error("offline")),
}));

function user(n: number, relation: UserSearchResult["relation"], pendingRequestId: string | null = null): UserSearchResult {
  return { id: "019a6b0e-0000-7000-8000-00000000010" + n, username: "user" + n, displayName: "User " + n, avatarUrl: null, isBot: false, relation, pendingRequestId };
}

function setupApi() {
  mocks.api.listFriends.mockResolvedValue([]);
  mocks.api.pendingCount.mockResolvedValue(0);
  mocks.api.listRequests.mockResolvedValue({ rows: [], nextCursor: null, hasMore: false });
  mocks.api.listConversations.mockResolvedValue([]);
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

async function mountPage(path = "/friends") {
  const auth = useAuthStore();
  auth.user = { ...ALICE, email: null };
  auth.status = "authenticated";
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/friends", component: FriendsPage },
      { path: "/:all(.*)", component: { render: () => null } },
    ],
  });
  await router.push(path);
  const wrapper = mount(FriendsPage, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

/** 等待请求 Promise、过渡动画和弹窗打开。 */
async function settle() {
  await flushPromises();
  await new Promise(resolve => setTimeout(resolve, 50));
  await flushPromises();
}

function clickButton(root: ParentNode, text: string) {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent!.trim() === text);
  if (!found) throw new Error("找不到按钮：" + text);
  found.click();
}

/** 好友标签页的文字，连续空白合并为一个空格。 */
function friendsPanelText(): string {
  return document.querySelector('[role="tabpanel"][aria-label="好友"]')!.textContent!.replace(/\s+/g, " ");
}

/** 查找结果里可点击的按钮文字（“等待验证”“这是你自己”是禁用按钮，不算）。 */
function resultButtons(): string[] {
  return Array.from(document.querySelectorAll('[data-test="search-results"] li button:not(:disabled)')).map(button => button.textContent!.trim());
}

async function search(keyword: string) {
  clickButton(document, "添加好友");
  await settle();
  const field = document.querySelector<HTMLInputElement>('input[aria-label="查找关键词"]')!;
  field.value = keyword;
  field.dispatchEvent(new Event("input"));
  await flushPromises();
  document.querySelector<HTMLFormElement>('form[role="search"]')!.dispatchEvent(new Event("submit"));
  await settle();
}

describe("联系人页：添加好友", () => {
  it("查找结果按关系显示按钮，翻页时请求下一页", async () => {
    setupApi();
    const rows = [user(1, "none"), user(2, "request_sent"), user(3, "request_received", "req-3"), user(4, "friend")];
    mocks.api.searchUsers.mockResolvedValue({ rows, page: 1, pageSize: 5, total: 12 });
    await mountPage();

    await search("  user ");

    expect(mocks.api.searchUsers).toHaveBeenLastCalledWith({ keyword: "user", page: 1, pageSize: 5 });
    // 已申请的一行显示禁用的“等待验证”按钮，不能点。
    expect(resultButtons()).toEqual(["添加", "同意对方申请", "查看资料"]);
    expect(document.querySelector('[data-test="search-results"]')!.textContent).toContain("等待验证");
    expect(document.body.textContent).toContain("找到 12 个用户");

    mocks.api.searchUsers.mockResolvedValue({ rows: [user(5, "none")], page: 2, pageSize: 5, total: 12 });
    const pageTwo = Array.from(document.querySelectorAll<HTMLElement>(".el-pager li")).find(item => item.textContent === "2")!;
    pageTwo.click();
    await settle();
    expect(mocks.api.searchUsers).toHaveBeenLastCalledWith({ keyword: "user", page: 2, pageSize: 5 });
    expect(resultButtons()).toEqual(["添加"]);
  });

  it("发送申请后该行变为“等待验证”；对方也申请过时直接成为好友", async () => {
    setupApi();
    const target = user(1, "none");
    const other = user(2, "none");
    mocks.api.searchUsers.mockResolvedValue({ rows: [target, other], page: 1, pageSize: 5, total: 2 });
    mocks.api.sendRequest.mockImplementation(async (toUserId: string) => ({
      id: "req-" + toUserId,
      requester: ALICE,
      addressee: toUserId === target.id ? target : other,
      message: "",
      status: toUserId === target.id ? "pending" : "accepted",
      createdAt: T,
      handledAt: toUserId === target.id ? null : T,
    }));
    // 互相申请直接成为好友后会重新拉取好友列表，这时服务端已有对方。
    const otherFriend = { id: other.id, username: other.username, displayName: other.displayName, friendSince: T, online: false };
    mocks.api.listFriends.mockResolvedValueOnce([]).mockResolvedValue([otherFriend]);
    await mountPage();
    await search("user");

    document.querySelectorAll<HTMLButtonElement>('[data-test="search-results"] li button')[0]!.click();
    await settle();
    clickButton(document, "发送申请");
    await settle();

    // 验证消息默认带上自己的昵称。
    expect(mocks.api.sendRequest).toHaveBeenCalledWith(target.id, "你好，我是 Alice");
    expect(resultButtons()).toEqual(["添加"]);
    expect(document.querySelector('[data-test="search-results"] li')!.textContent).toContain("等待验证");

    document.querySelectorAll<HTMLButtonElement>('[data-test="search-results"] li button:not(:disabled)')[0]!.click();
    await settle();
    clickButton(document, "发送申请");
    await settle();
    expect(resultButtons()).toEqual(["查看资料"]);
  });
});

describe("联系人页：新的朋友", () => {
  it("收到的和发出的合在一个列表里按时间排序；被拒绝的申请点“重新申请”直接弹窗", async () => {
    setupApi();
    const bob = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol", avatarUrl: null, isBot: false };
    const older = new Date(Date.now() - 3600_000).toISOString();
    const received: FriendRequest = { id: "req-r", requester: carol, addressee: ALICE, message: "", status: "pending", createdAt: older, handledAt: null };
    const rejected: FriendRequest = { id: "req-s", requester: ALICE, addressee: bob, message: "", status: "rejected", createdAt: T, handledAt: T };
    mocks.api.pendingCount.mockResolvedValue(1);
    mocks.api.listRequests.mockImplementation(async ({ direction }: { direction: string }) => ({ rows: direction === "received" ? [received] : [rejected], nextCursor: null, hasMore: false }));
    mocks.api.sendRequest.mockResolvedValue({ ...rejected, id: "req-new", status: "pending", handledAt: null });
    await mountPage();

    clickButton(document, "新的朋友1");
    await settle();
    const rows = Array.from(document.querySelectorAll('[data-test="request-list"] li')).map(li => li.textContent!.replace(/\s+/g, " "));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Bob");
    expect(rows[0]).toContain("对方已拒绝");
    expect(rows[1]).toContain("Carol");
    expect(rows[1]).toContain("请求添加你为好友");

    // “重新申请”收在更多菜单里
    document.querySelector<HTMLButtonElement>('[aria-label="更多操作：Bob"]')!.click();
    await settle();
    Array.from(document.querySelectorAll<HTMLElement>(".el-dropdown-menu__item"))
      .find(item => item.textContent!.trim() === "重新申请")!
      .click();
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("@bob");
    clickButton(dialog, "发送申请");
    await settle();
    expect(mocks.api.sendRequest).toHaveBeenCalledWith(bob.id, "你好，我是 Alice");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("同意后好友列表里出现对方", async () => {
    setupApi();
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol", avatarUrl: null, isBot: false };
    const pending: FriendRequest = { id: "req-1", requester: carol, addressee: ALICE, message: "我是 Carol", status: "pending", createdAt: T, handledAt: null };
    mocks.api.pendingCount.mockResolvedValue(1);
    mocks.api.listRequests.mockImplementation(async ({ direction }: { direction: string }) => ({ rows: direction === "received" ? [pending] : [], nextCursor: null, hasMore: false }));
    mocks.api.handleRequest.mockResolvedValue({ ...pending, status: "accepted", handledAt: T });
    // 同意后会重新拉取好友列表（取回对方的在线状态），这时服务端已有 Carol。
    mocks.api.listFriends.mockResolvedValueOnce([]).mockResolvedValue([{ ...carol, friendSince: T, online: true }]);
    await mountPage();

    expect(mocks.api.listRequests).toHaveBeenCalledWith({ direction: "received", limit: 50 });
    clickButton(document, "新的朋友1");
    await settle();
    expect(document.querySelector('[data-test="request-list"]')!.textContent).toContain("我是 Carol");
    expect(document.querySelector('[data-test="request-list"]')!.textContent).toContain("@carol");

    clickButton(document, "同意");
    await settle();

    expect(mocks.api.handleRequest).toHaveBeenCalledWith("req-1", "accepted");
    expect(document.querySelector('[data-test="request-list"]')!.textContent).toContain("已同意");
    expect(document.querySelector('[role="tabpanel"][aria-label="好友"]')!.textContent).toContain("Carol");
    expect(document.querySelector('[role="tabpanel"][aria-label="好友"]')!.textContent).toContain("[在线]");
  });
});

describe("联系人页：在线状态", () => {
  it("好友列表显示在线状态，收到 presence.changed 后更新", async () => {
    setupApi();
    const bob = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false, friendSince: T, online: true };
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol", avatarUrl: null, isBot: false, friendSince: T, online: false };
    mocks.api.listFriends.mockResolvedValue([bob, carol]);
    await mountPage();

    // 在线的排在前面，分组标题显示“在线数/总数”。
    expect(friendsPanelText()).toMatch(/1\/2.*Bob.*\[在线\].*Carol.*\[离线\]/);

    useFriendsStore().presenceChanged(bob.id, false);
    await flushPromises();
    expect(friendsPanelText()).toContain("0/2");
    expect(friendsPanelText()).not.toContain("[在线]");
  });

  it("?u= 指定好友（从聊天页的会话详情进入）时直接打开这位好友；之后可以切换到别人", async () => {
    setupApi();
    const bob = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false, friendSince: T, online: true };
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol", avatarUrl: null, isBot: false, friendSince: T, online: false };
    mocks.api.listFriends.mockResolvedValue([bob, carol]);
    await mountPage("/friends?u=" + carol.id);

    expect(current()).toContain("Carol");

    // 好友列表因在线状态变化更新后，不会把选择拉回 ?u= 指定的好友。
    Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find(b => b.textContent!.includes("Bob") && b.textContent!.includes("在线"))!
      .click();
    await flushPromises();
    useFriendsStore().presenceChanged(carol.id, true);
    await flushPromises();
    expect(current()).toContain("Bob");
  });
});

/** 当前选中的列表项（好友、申请等）的文字。 */
const current = () => document.querySelector('button[aria-current="true"]')?.textContent ?? "";

describe("联系人页：群聊", () => {
  it("显示会话列表里的群聊，选中后读取成员", async () => {
    setupApi();
    const bob = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
    const group = {
      id: "conv-g",
      type: "group" as const,
      title: "周末爬山",
      peer: null,
      memberCount: 2,
      lastSeq: 0,
      lastMessage: null,
      lastMessageAt: null,
      createdAt: T,
      canSend: true,
      unreadCount: 0,
      myRole: "owner" as const,
    };
    const direct = { ...group, id: "conv-d", type: "direct" as const, title: null, peer: bob, lastSeq: 1 };
    mocks.api.listConversations.mockResolvedValue([group, direct]);
    mocks.api.getConversation.mockResolvedValue({
      ...group,
      creatorId: ALICE.id,
      members: [
        { ...ALICE, role: "owner" as const, muted: false, joinedAt: T },
        { ...bob, role: "member" as const, muted: false, joinedAt: T },
      ],
    });
    await mountPage();

    // 好友 / 群聊 是 el-segmented：每一项是 label 包着单选 input，点 input 切换。
    const groupsTab = Array.from(document.querySelectorAll<HTMLLabelElement>(".el-segmented__item")).find(item => item.textContent!.trim() === "群聊1")!;
    groupsTab.querySelector("input")!.click();
    await settle();
    const panel = document.querySelector('[role="tabpanel"][aria-label="群聊"]')!;
    expect(panel.textContent).toContain("周末爬山");
    expect(panel.textContent).toContain("2 人");

    clickButton(panel, "周周末爬山2 人");
    await settle();
    expect(mocks.api.getConversation).toHaveBeenCalledWith("conv-g");
    expect(document.body.textContent).toContain("群主：Alice（我）");
    expect(document.body.textContent).toContain("Bob");
  });
});
