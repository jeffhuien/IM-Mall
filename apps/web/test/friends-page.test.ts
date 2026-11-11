import type { FriendRequest, UserSearchResult } from "@im-mall/api-client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import FriendsPage from "../src/pages/friends.vue";
import { useAuthStore } from "../src/stores/auth";

const T = new Date().toISOString();

// 好友状态用真实的 friends store，只替换底层接口函数，覆盖页面与 store 的配合。
const { ALICE, mocks } = vi.hoisted(() => ({
  ALICE: { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice" },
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
  return { id: "019a6b0e-0000-7000-8000-00000000010" + n, username: "user" + n, displayName: "User " + n, relation, pendingRequestId };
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

function resultButtons(): string[] {
  return Array.from(document.querySelectorAll('[data-test="search-results"] li button')).map(button => button.textContent!.trim());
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
    // 已申请的一行显示“等待验证”标签，不是按钮。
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
    mocks.api.listFriends.mockResolvedValueOnce([]);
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

    document.querySelectorAll<HTMLButtonElement>('[data-test="search-results"] li button')[0]!.click();
    await settle();
    clickButton(document, "发送申请");
    await settle();
    expect(resultButtons()).toEqual(["查看资料"]);
  });
});

describe("联系人页：从聊天页重新添加好友（?add=用户名）", () => {
  it("还没有申请时直接打开申请弹窗", async () => {
    setupApi();
    mocks.api.searchUsers.mockResolvedValue({ rows: [user(1, "none")], page: 1, pageSize: 5, total: 1 });
    await mountPage("/friends?add=user1");
    await settle();

    expect(mocks.api.searchUsers).toHaveBeenCalledWith({ keyword: "user1", page: 1, pageSize: 5 });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("@user1");
    clickButton(dialog, "发送申请");
    await settle();
    expect(mocks.api.sendRequest).toHaveBeenCalledWith(user(1, "none").id, "你好，我是 Alice");
  });

  it("已经申请过时不弹窗，查找结果显示“等待验证”", async () => {
    setupApi();
    mocks.api.searchUsers.mockResolvedValue({ rows: [user(1, "request_sent")], page: 1, pageSize: 5, total: 1 });
    await mountPage("/friends?add=user1");
    await settle();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('[data-test="search-results"]')!.textContent).toContain("等待验证");
  });
});

describe("联系人页：新的朋友", () => {
  it("同意后好友列表里出现对方", async () => {
    setupApi();
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol" };
    const pending: FriendRequest = { id: "req-1", requester: carol, addressee: ALICE, message: "我是 Carol", status: "pending", createdAt: T, handledAt: null };
    mocks.api.pendingCount.mockResolvedValue(1);
    mocks.api.listRequests.mockImplementation(async ({ direction }: { direction: string }) => ({ rows: direction === "received" ? [pending] : [], nextCursor: null, hasMore: false }));
    mocks.api.handleRequest.mockResolvedValue({ ...pending, status: "accepted", handledAt: T });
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
  });
});

describe("联系人页：群聊", () => {
  it("显示会话列表里的群聊，选中后读取成员", async () => {
    setupApi();
    const bob = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob" };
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
    };
    const direct = { ...group, id: "conv-d", type: "direct" as const, title: null, peer: bob, lastSeq: 1 };
    mocks.api.listConversations.mockResolvedValue([group, direct]);
    mocks.api.getConversation.mockResolvedValue({ ...group, creatorId: ALICE.id, members: [ALICE, bob] });
    await mountPage();

    clickButton(document, "群聊1");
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
