import { ErrorCode } from "@im-mall/api-client";
import { ApiError, type FriendRequest, type UserSearchResult } from "@im-mall/im-core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import EditNicknameDialog from "../src/components/EditNicknameDialog.vue";
import FriendsPage from "../src/pages/friends.vue";

const T = "2026-11-09T08:00:00.000000Z";

// 好友状态用真实的 createFriendStore，只替换底层接口，覆盖页面与 store 的配合。
const { ALICE, mocks } = vi.hoisted(() => ({
  ALICE: { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice" },
  mocks: {
    updateProfile: vi.fn(),
    api: {
      searchUsers: vi.fn(),
      listFriends: vi.fn(),
      removeFriend: vi.fn(),
      listRequests: vi.fn(),
      pendingCount: vi.fn(),
      sendRequest: vi.fn(),
      handleRequest: vi.fn(),
    },
  },
}));

vi.mock("~/api/client", async () => {
  const { createFriendStore } = await import("@im-mall/im-core");
  return {
    auth: {
      getSnapshot: () => ({ status: "authenticated", user: { ...ALICE, email: null } }),
      subscribe: () => () => {},
      updateProfile: mocks.updateProfile,
    },
    friendsApi: mocks.api,
    friendStore: createFriendStore(mocks.api),
  };
});

function user(n: number, relation: UserSearchResult["relation"], pendingRequestId: string | null = null): UserSearchResult {
  return { id: "019a6b0e-0000-7000-8000-00000000010" + n, username: "user" + n, displayName: "User " + n, relation, pendingRequestId };
}

function setupApi() {
  mocks.api.listFriends.mockResolvedValue([]);
  mocks.api.pendingCount.mockResolvedValue(0);
  mocks.api.listRequests.mockResolvedValue({ rows: [], nextCursor: null, hasMore: false });
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

async function mountPage(tab: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/friends", component: FriendsPage },
      { path: "/:all(.*)", component: { render: () => null } },
    ],
  });
  await router.push("/friends?tab=" + tab);
  const wrapper = mount(FriendsPage, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

/** 等待请求 Promise、过渡动画和对话框打开。 */
async function settle() {
  await flushPromises();
  await new Promise(resolve => setTimeout(resolve, 50));
  await flushPromises();
}

function buttonTexts(root: ParentNode, selector: string): string[] {
  return Array.from(root.querySelectorAll(selector + " li button")).map(button => button.textContent!.trim());
}

function clickButton(root: ParentNode, text: string) {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent!.trim() === text);
  if (!found) throw new Error("找不到按钮：" + text);
  found.click();
}

async function search(wrapper: Awaited<ReturnType<typeof mountPage>>, keyword: string) {
  await wrapper.find('input[placeholder="输入昵称或用户名"]').setValue(keyword);
  await wrapper.find("form").trigger("submit");
  await settle();
}

describe("好友页：添加好友", () => {
  it("搜索结果分页，按 relation 显示按钮", async () => {
    setupApi();
    const rows = [user(1, "none"), user(2, "request_sent"), user(3, "request_received", "req-3"), user(4, "friend")];
    mocks.api.searchUsers.mockResolvedValue({ rows, page: 1, pageSize: 20, total: 45 });
    const wrapper = await mountPage("add");

    await search(wrapper, "  user ");

    expect(mocks.api.searchUsers).toHaveBeenLastCalledWith({ keyword: "user", page: 1, pageSize: 20 });
    expect(buttonTexts(document, '[data-test="search-results"]')).toEqual(["添加", "已申请", "同意", "已是好友"]);

    mocks.api.searchUsers.mockResolvedValue({ rows: [user(5, "none")], page: 2, pageSize: 20, total: 45 });
    const pageTwo = Array.from(document.querySelectorAll<HTMLElement>(".el-pager li")).find(item => item.textContent === "2")!;
    pageTwo.click();
    await settle();
    expect(mocks.api.searchUsers).toHaveBeenLastCalledWith({ keyword: "user", page: 2, pageSize: 20 });
    expect(buttonTexts(document, '[data-test="search-results"]')).toEqual(["添加"]);
  });

  it("发送申请后该行变为“已申请”；对方也申请过时变为“已是好友”", async () => {
    setupApi();
    const target = user(1, "none");
    mocks.api.searchUsers.mockResolvedValue({ rows: [target, user(2, "none")], page: 1, pageSize: 20, total: 2 });
    mocks.api.sendRequest.mockImplementation(async (toUserId: string) => ({
      id: "req-new",
      requester: ALICE,
      addressee: toUserId === target.id ? target : user(2, "none"),
      message: "",
      status: toUserId === target.id ? "pending" : "accepted",
      createdAt: T,
      handledAt: toUserId === target.id ? null : T,
    }));
    const wrapper = await mountPage("add");
    await search(wrapper, "user");

    document.querySelectorAll<HTMLButtonElement>('[data-test="search-results"] li button')[0]!.click();
    await settle();
    clickButton(document, "发送");
    await settle();

    // 验证消息默认带上自己的昵称。
    expect(mocks.api.sendRequest).toHaveBeenCalledWith(target.id, "我是 Alice");
    expect(buttonTexts(document, '[data-test="search-results"]')).toEqual(["已申请", "添加"]);

    document.querySelectorAll<HTMLButtonElement>('[data-test="search-results"] li button')[1]!.click();
    await settle();
    clickButton(document, "发送");
    await settle();
    expect(buttonTexts(document, '[data-test="search-results"]')).toEqual(["已申请", "已是好友"]);
  });
});

describe("好友页：新的朋友", () => {
  it("同意后切到好友标签可以看到对方", async () => {
    setupApi();
    const carol = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol" };
    const pending: FriendRequest = { id: "req-1", requester: carol, addressee: ALICE, message: "我是 Carol", status: "pending", createdAt: T, handledAt: null };
    mocks.api.pendingCount.mockResolvedValue(1);
    mocks.api.listRequests.mockResolvedValue({ rows: [pending], nextCursor: null, hasMore: false });
    mocks.api.handleRequest.mockResolvedValue({ ...pending, status: "accepted", handledAt: T });
    const wrapper = await mountPage("requests");

    expect(mocks.api.listRequests).toHaveBeenCalledWith({ direction: "received", cursor: null });
    expect(document.querySelector('[data-test="request-list"]')!.textContent).toContain("我是 Carol");
    clickButton(document, "同意");
    await settle();

    expect(mocks.api.handleRequest).toHaveBeenCalledWith("req-1", "accepted");
    expect(document.querySelector('[data-test="request-list"]')!.textContent).toContain("已添加");

    await wrapper.find("#tab-friends").trigger("click");
    await settle();
    expect(document.querySelector('[data-test="friend-list"]')!.textContent).toContain("Carol");
  });
});

describe("修改昵称对话框", () => {
  it("422000 的字段错误标在输入框下", async () => {
    mocks.updateProfile.mockRejectedValue(new ApiError(422, ErrorCode.VALIDATION_FAILED, "请求参数不正确", { fields: [{ field: "displayName", msg: "昵称不能包含换行等控制字符" }] }));
    const wrapper = mount(EditNicknameDialog, { props: { modelValue: false }, attachTo: document.body });
    await wrapper.setProps({ modelValue: true });
    await settle();

    const input = document.querySelector<HTMLInputElement>('input[placeholder="昵称"]')!;
    expect(input.value).toBe("Alice");
    input.value = "坏\u0007名字";
    input.dispatchEvent(new Event("input"));
    clickButton(document, "保存");
    await settle();
    await new Promise(resolve => setTimeout(resolve, 200));

    expect(mocks.updateProfile).toHaveBeenCalledWith({ displayName: "坏\u0007名字" });
    expect(document.querySelector(".el-form-item__error")?.textContent?.trim()).toBe("昵称不能包含换行等控制字符");
  });
});
