import { ApiError, type ConversationDetail, type ConversationMember, type ConversationSummary, ErrorCode, type MemberRole, type Message } from "@im-mall/api-client";
import { config, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import ChatPage from "../src/pages/index.vue";
import { AI_ASSISTANT_ID } from "../src/composables/ai";
import { useAiStore } from "../src/stores/ai";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useFriendsStore } from "../src/stores/friends";
import { useMessagesStore } from "../src/stores/messages";
import { useNotificationsStore } from "../src/stores/notifications";
import { useSocketStore } from "../src/stores/socket";

const ALICE = { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false };
const BOB = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
const CAROL = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol", avatarUrl: null, isBot: false };
const NOW = Date.now();
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString().replace("Z", "000Z");

const { mocks } = vi.hoisted(() => ({
  mocks: {
    api: {
      listConversations: vi.fn(),
      getConversation: vi.fn(),
      listMessages: vi.fn(),
      createDirect: vi.fn(),
      createGroup: vi.fn(),
      markRead: vi.fn(),
      sendFriendRequest: vi.fn(),
      listFriends: vi.fn(),
      removeFriend: vi.fn(),
      pendingRequestCount: vi.fn(),
      renameGroup: vi.fn(),
      addGroupMembers: vi.fn(),
      updateGroupMember: vi.fn(),
      removeGroupMember: vi.fn(),
      getFileUrl: vi.fn(),
    },
    send: vi.fn(),
  },
}));

// 会话与消息用真实的 store，只替换接口函数和 Socket 发送，覆盖页面与 store 的配合。
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  ...mocks.api,
}));

function summary(overrides: Partial<ConversationSummary>): ConversationSummary {
  return {
    id: "c1",
    type: "group",
    title: "周末爬山",
    peer: null,
    memberCount: 3,
    lastSeq: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: iso(500),
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
    ...overrides,
  };
}

function member(user: typeof ALICE, role: MemberRole = "member", muted = false): ConversationMember {
  return { ...user, role, muted, joinedAt: iso(500) };
}

function message(seq: number, overrides: Partial<Message> = {}): Message {
  return {
    id: "m" + seq,
    conversationId: "c1",
    seq,
    sender: BOB,
    clientMessageId: "cm" + seq,
    type: "text",
    content: "消息 " + seq,
    file: null,
    createdAt: iso(60 - seq),
    recall: null,
    mentions: [],
    ...overrides,
  };
}

const GROUP = summary({
  id: "c1",
  lastSeq: 2,
  lastMessageAt: iso(58),
  lastMessage: { seq: 2, senderId: BOB.id, senderName: "Bob", type: "text", content: "消息 2", createdAt: iso(58), recalledBy: null, recalledByName: null },
});
const DIRECT = summary({
  id: "c2",
  type: "direct",
  title: null,
  peer: CAROL,
  memberCount: 2,
  lastSeq: 1,
  lastMessageAt: iso(5),
  lastMessage: { seq: 1, senderId: ALICE.id, senderName: "Alice", type: "text", content: "第一行\n第二行", createdAt: iso(5), recalledBy: null, recalledByName: null },
});

function setup(rows: ConversationSummary[] = [GROUP, DIRECT]) {
  // 每次返回副本：store 会就地修改会话（如 canSend），不能改到这里的常量。
  mocks.api.listConversations.mockImplementation(async () => rows.map(row => ({ ...row })));
  mocks.api.getConversation.mockImplementation(
    async (id: string) => ({ ...rows.find(r => r.id === id)!, creatorId: ALICE.id, members: [member(ALICE, "owner"), member(BOB), member(CAROL)] }) as ConversationDetail,
  );
  mocks.api.listMessages.mockResolvedValue({ rows: [message(1), message(2)], hasMore: false, nextCursor: null });
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  localStorage.clear(); // 草稿存在 localStorage，不留到下一个测试
});

/** 模拟刷新页面：新的 pinia，store 从头开始（localStorage 保留）。 */
function freshPinia() {
  const pinia = createPinia();
  setActivePinia(pinia);
  config.global.plugins = [pinia];
}

async function mountPage(query = "") {
  // 每个测试都是新的 pinia（test/setup.ts），store 状态不会残留。
  const auth = useAuthStore();
  auth.user = { ...ALICE, email: null };
  auth.status = "authenticated";
  vi.spyOn(useSocketStore(), "sendMessage").mockImplementation(mocks.send);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: ChatPage },
      { path: "/:all(.*)", component: { render: () => null } },
    ],
  });
  await router.push("/" + query);
  const wrapper = mount(ChatPage, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

/** 会话列表中标题包含 title 的一项。 */
const itemOf = (title: string) => Array.from(document.querySelectorAll('ul[aria-label="会话列表"] li')).find(li => li.textContent!.includes(title))!;
/** 这一项的未读气泡文字，没有气泡时为 null。 */
const badge = (title: string) => itemOf(title).querySelector('[aria-label$="条未读"]')?.textContent ?? null;

const buttonOf = (root: ParentNode, text: string) => Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent!.trim() === text);

describe("聊天页", () => {
  it("会话列表按最近消息排序，私聊显示对方昵称，摘要带发送者，换行替换为空格", async () => {
    setup();
    await mountPage();

    const items = Array.from(document.querySelectorAll('ul[aria-label="会话列表"] li')).map(li => li.textContent!.replace(/\s+/g, " ").trim());
    expect(items[0]).toContain("Carol");
    expect(items[0]).toContain("你：第一行 第二行");
    expect(items[1]).toContain("周末爬山");
    expect(items[1]).toContain("Bob：消息 2");
  });

  it("桌面端默认打开最近的会话，消息按顺序显示，群聊显示发送者昵称", async () => {
    setup([GROUP]);
    await mountPage();

    expect(mocks.api.listMessages).toHaveBeenCalledWith("c1", { limit: 50 });
    const list = document.querySelector('[aria-label="消息列表"]')!;
    expect(list.textContent).toContain("消息 1");
    expect(list.textContent).toContain("消息 2");
    expect(list.textContent).toContain("Bob");
    expect(document.querySelector("h2")!.textContent).toContain("周末爬山");
  });

  it("私聊显示好友的在线状态：列表头像上的绿点、标题栏的“在线”", async () => {
    setup();
    useFriendsStore().friends = [{ ...CAROL, friendSince: iso(1000), online: true }];
    await mountPage();

    expect(itemOf("Carol").querySelector('[data-test="online-dot"]')).not.toBeNull();
    expect(itemOf("周末爬山").querySelector('[data-test="online-dot"]')).toBeNull();
    expect(document.body.textContent).toContain("@carol · 在线");

    useFriendsStore().presenceChanged(CAROL.id, false);
    await flushPromises();
    expect(itemOf("Carol").querySelector('[data-test="online-dot"]')).toBeNull();
    expect(document.body.textContent).toContain("@carol · 离线");
  });

  it("往上翻历史时来了新消息不标为已读，滚回底部后才标", async () => {
    setup([GROUP]);
    mocks.api.markRead.mockResolvedValue({});
    await mountPage();
    // jsdom 没有布局：手动设置滚动尺寸，模拟停在上方（距底部 700px）。
    const box = document.querySelector<HTMLElement>('[aria-label="消息列表"]')!;
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 300 });
    box.scrollTop = 0;

    // 与 socket store 收到 message.created 时的处理相同。
    const incoming = message(3);
    useMessagesStore().receive(incoming);
    useConversationsStore().receive(incoming);
    await flushPromises();
    expect(badge("周末爬山")).toBe("1");
    expect(mocks.api.markRead).not.toHaveBeenCalled();

    box.scrollTop = 700;
    box.dispatchEvent(new Event("scroll"));
    await flushPromises();
    expect(mocks.api.markRead).toHaveBeenCalledWith("c1", 3);
    expect(badge("周末爬山")).toBeNull();
  });

  it("从别的页面回到聊天页时，打开上次的会话而不是列表第一项", async () => {
    setup();
    const first = await mountPage();
    expect(document.querySelector("h2")!.textContent).toContain("Carol");
    itemOf("周末爬山").querySelector("button")!.click();
    await flushPromises();
    first.unmount();

    await mountPage();

    expect(document.querySelector("h2")!.textContent).toContain("周末爬山");
  });

  it("草稿：切换会话后列表显示“[草稿]”，刷新页面再进入会话时恢复，发送后清除", async () => {
    setup();
    const first = await mountPage("?c=c1");
    await typeInComposer("写了一半的话");
    itemOf("Carol").querySelector("button")!.click();
    await flushPromises();
    expect(itemOf("周末爬山").textContent).toContain("[草稿] 写了一半的话");
    expect(document.querySelector<HTMLTextAreaElement>("#composer")!.value).toBe("");

    // 刷新页面（store 全部重来）：再进入会话时恢复草稿
    first.unmount();
    freshPinia();
    await mountPage("?c=c1");
    expect(document.querySelector<HTMLTextAreaElement>("#composer")!.value).toBe("写了一半的话");

    // 发送后清除，刷新后也不再出现
    mocks.send.mockResolvedValue(message(3, { content: "写了一半的话" }));
    buttonOf(document, "发送")!.click();
    await flushPromises();
    expect(localStorage.getItem("imMall.drafts." + ALICE.id)).toBeNull();
  });

  it("?c= 指定的会话（含没有消息、不在列表中的私聊）直接打开", async () => {
    const empty = summary({ id: "c9", type: "direct", title: null, peer: BOB, memberCount: 2 });
    setup([GROUP]);
    mocks.api.getConversation.mockResolvedValue({ ...empty, creatorId: ALICE.id, members: [member(ALICE), member(BOB)] });
    mocks.api.listMessages.mockResolvedValue({ rows: [], hasMore: false, nextCursor: null });
    await mountPage("?c=c9");

    expect(document.querySelector("h2")!.textContent).toContain("Bob");
    expect(document.body.textContent).toContain("还没有消息，打个招呼吧");
  });

  it("发送：先显示发送中，ack 后成为正式消息，正文按纯文本显示（不解析 HTML）", async () => {
    setup([GROUP]);
    let ack!: (m: Message) => void;
    mocks.send.mockReturnValue(new Promise<Message>(resolve => (ack = resolve)));
    await mountPage();

    const input = document.querySelector<HTMLTextAreaElement>("#composer")!;
    input.value = "<b>你好</b>  ";
    input.dispatchEvent(new Event("input"));
    await flushPromises();
    buttonOf(document, "发送")!.click();
    await flushPromises();

    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "c1", content: "<b>你好</b>" }));
    const list = document.querySelector('[aria-label="消息列表"]')!;
    expect(list.textContent).toContain("<b>你好</b>");
    expect(list.querySelector("b")).toBeNull();
    expect(list.textContent).toContain("发送中…");

    // ack 里带着发送时生成的 clientMessageId，据此与 pending 对账
    const sent = mocks.send.mock.calls[0]![0] as { clientMessageId: string };
    ack(message(3, { sender: ALICE, content: "<b>你好</b>", clientMessageId: sent.clientMessageId }));
    await flushPromises();
    expect(list.textContent).not.toContain("发送中…");
    expect(input.value).toBe("");
  });

  it("发送失败显示原因，可以重试或删除", async () => {
    setup([GROUP]);
    mocks.send.mockRejectedValueOnce(new ApiError(429, ErrorCode.TOO_MANY_REQUESTS, "发送太频繁，请稍后再试"));
    await mountPage();

    const input = document.querySelector<HTMLTextAreaElement>("#composer")!;
    input.value = "hi";
    input.dispatchEvent(new Event("input"));
    await flushPromises();
    buttonOf(document, "发送")!.click();
    await flushPromises();

    const list = document.querySelector('[aria-label="消息列表"]')!;
    expect(list.textContent).toContain("发送太频繁，请稍后再试");
    mocks.send.mockResolvedValueOnce(message(3, { sender: ALICE, content: "hi" }));
    document.querySelector<HTMLButtonElement>('button[aria-label="发送失败，点击重试"]')!.click();
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.send.mock.calls[1]![0].clientMessageId).toBe(mocks.send.mock.calls[0]![0].clientMessageId);
    expect(list.textContent).not.toContain("发送太频繁");
  });

  it("canSend 为 false 时输入框禁用，提示重新添加好友", async () => {
    setup([{ ...DIRECT, canSend: false }]);
    await mountPage();

    expect(document.querySelector("#composer")).toBeNull();
    expect(document.body.textContent).toContain("你们已不是好友，无法发送新消息");
  });

  it("“重新添加好友”在本页直接弹窗；对方也申请过时直接成为好友，可以继续发消息", async () => {
    setup([{ ...DIRECT, canSend: false }]);
    mocks.api.sendFriendRequest.mockResolvedValue({ id: "req-1", requester: ALICE, addressee: CAROL, message: "", status: "accepted", createdAt: iso(0), handledAt: iso(0) });
    mocks.api.listFriends.mockResolvedValue([{ ...CAROL, friendSince: iso(0), online: false }]);
    mocks.api.pendingRequestCount.mockResolvedValue(0);
    await mountPage();

    buttonOf(document, "重新添加好友")!.click();
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("@carol");
    buttonOf(dialog, "发送申请")!.click();
    await flushPromises();

    expect(mocks.api.sendFriendRequest).toHaveBeenCalledWith(CAROL.id, "你好，我是 Alice");
    expect(document.querySelector("#composer")).not.toBeNull();
  });

  it("对方同意好友申请（friend.request.accepted）：和他的私聊恢复输入框，其他锁着的私聊不变", async () => {
    const other = summary({ id: "c3", type: "direct", title: null, peer: BOB, memberCount: 2, lastSeq: 1, lastMessageAt: iso(1), lastMessage: DIRECT.lastMessage, canSend: false });
    setup([{ ...DIRECT, canSend: false }, other]);
    await mountPage("?c=c2");
    expect(document.querySelector("#composer")).toBeNull();

    useFriendsStore().requestAccepted({ ...CAROL, friendSince: iso(0), online: false });
    await flushPromises();

    expect(document.querySelector("#composer")).not.toBeNull();
    expect(useConversationsStore().conversations.find(c => c.id === "c3")!.canSend).toBe(false);
  });

  it("无权限（404000）显示提示并刷新会话列表", async () => {
    setup([GROUP]);
    mocks.api.getConversation.mockRejectedValue(new ApiError(404, ErrorCode.NOT_FOUND, "会话不存在"));
    await mountPage("?c=someone-elses");

    expect(document.body.textContent).toContain("会话不存在或你不是成员");
    // 同时刷新会话列表（与页面加载时的刷新合并为一次请求）
    expect(mocks.api.listConversations).toHaveBeenCalled();
  });

  it("未读：列表显示气泡，打开会话后标为已读；别的会话来了消息气泡加一，自己发的不算", async () => {
    setup([DIRECT, { ...GROUP, unreadCount: 3 }]);
    mocks.api.markRead.mockResolvedValue({});
    await mountPage();

    // 默认打开最近的私聊，群聊在后台，显示 3 条未读。
    expect(badge("周末爬山")).toBe("3");
    expect(mocks.api.markRead).not.toHaveBeenCalled();

    itemOf("周末爬山").querySelector("button")!.click();
    await flushPromises();
    expect(mocks.api.markRead).toHaveBeenCalledWith("c1", 2);
    expect(badge("周末爬山")).toBeNull();

    const conversations = useConversationsStore();
    conversations.receive(message(2, { id: "x2", conversationId: "c2", sender: CAROL }));
    conversations.receive(message(3, { id: "x3", conversationId: "c2", sender: CAROL }));
    await flushPromises();
    expect(badge("Carol")).toBe("2");
    conversations.receive(message(4, { id: "x4", conversationId: "c2", sender: ALICE }));
    await flushPromises();
    expect(badge("Carol")).toBeNull();
  });

  it("没有会话时提示添加好友", async () => {
    setup([]);
    await mountPage();

    expect(document.body.textContent).toContain("还没有会话");
    expect(document.body.textContent).toContain("去添加好友");
  });
});

// ---- 会话详情：私聊对方的好友信息 ----

const panel = () => document.querySelector('aside[aria-label="会话详情"]');
const infoOf = (label: string) =>
  Array.from(panel()?.querySelectorAll(".info-row") ?? [])
    .find(row => row.querySelector("dt")?.textContent === label)
    ?.querySelector("dd")
    ?.textContent?.trim();

describe("聊天页：会话详情中的好友信息", () => {
  it("私聊的会话详情显示对方昵称、用户名、在线状态与成为好友的日期", async () => {
    setup();
    useFriendsStore().friends = [{ ...CAROL, friendSince: "2026-01-15T08:00:00.000000Z", online: true }];
    await mountPage("?c=c2");

    document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
    await flushPromises();

    expect(infoOf("昵称")).toBe("Carol");
    expect(infoOf("用户名")).toBe("@carol");
    expect(infoOf("状态")).toBe("在线");
    expect(infoOf("成为好友")).toBe("2026年1月15日");
    expect(buttonOf(panel()!, "在联系人中查看")).toBeDefined();
    expect(buttonOf(panel()!, "删除好友")).toBeDefined();
  });

  it("在会话详情中删除好友：确认后解除关系，改为可重新添加", async () => {
    setup();
    useFriendsStore().friends = [{ ...CAROL, friendSince: iso(1000), online: false }];
    mocks.api.removeFriend.mockResolvedValue(undefined);
    await mountPage("?c=c2");
    document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
    await flushPromises();
    expect(infoOf("状态")).toBe("离线");

    buttonOf(panel()!, "删除好友")!.click();
    // el-popconfirm 由定时器打开确认框，等它出现。
    await vi.waitFor(() => expect(document.querySelector(".el-popconfirm")).not.toBeNull());
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>(".el-popconfirm button")).find(b => b.textContent!.trim() === "删除")!;
    confirm.click();
    await flushPromises();

    expect(mocks.api.removeFriend).toHaveBeenCalledWith(CAROL.id);
    expect(infoOf("状态")).toBe("已不是好友");
    expect(infoOf("成为好友")).toBeUndefined();
    expect(buttonOf(panel()!, "重新添加好友")).toBeDefined();
    expect(buttonOf(panel()!, "删除好友")).toBeUndefined();
  });
});

// ---- 粘贴、拖拽、选择图片和文件 ----

const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "截图.png", { type: "image/png" });
const svg = () => new File(["<svg></svg>"], "图标.svg", { type: "image/svg+xml" });
const pdf = () => new File(["%PDF"], "报告.pdf", { type: "application/pdf" });

/** jsdom 没有 ClipboardEvent.clipboardData 与 DataTransfer，按需要的字段构造。 */
function fire(target: Element, type: string, data: Record<string, unknown>, key: "clipboardData" | "dataTransfer") {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, key, { value: data });
  target.dispatchEvent(event);
  return event;
}

async function openChat() {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 800, height: 600, close() {} })),
  );
  globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
  globalThis.URL.revokeObjectURL = vi.fn();
  setup([GROUP]);
  await mountPage();
  return vi.spyOn(useMessagesStore(), "sendAttachment").mockImplementation(() => {});
}

const stagedNames = () => Array.from(document.querySelectorAll('[aria-label="待发送的图片和文件"] li')).map(li => li.querySelector("img")?.getAttribute("alt") ?? li.textContent!.trim());

// ---- 群管理（docs/design/P2-03） ----

/** 打开会话详情面板，再进入群成员列表。 */
async function openMembers() {
  document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
  await flushPromises();
  buttonOf(document.body, "群聊成员查看 3 名群成员")!.click();
  await flushPromises();
}

/** 当前展开的下拉菜单的选项（其他成员的菜单已渲染但隐藏）。 */
const menuItems = () => Array.from(document.querySelectorAll<HTMLElement>(".el-dropdown-menu__item")).filter(item => item.closest<HTMLElement>(".el-popper")?.style.display !== "none");

describe("聊天页：群管理", () => {
  it("群主：成员列表显示角色，可以对其他成员禁言；自己没有操作菜单", async () => {
    setup([{ ...GROUP, myRole: "owner" }]);
    await mountPage("?c=c1");
    await openMembers();

    const list = document.querySelector('aside[aria-label="群聊成员"]')!;
    expect(list.textContent).toContain("群主");
    expect(list.querySelector('button[aria-label="管理 Alice"]')).toBeNull();
    list.querySelector<HTMLButtonElement>('button[aria-label="管理 Bob"]')!.click();
    // el-dropdown 经过 setTimeout 才显示菜单
    await new Promise(resolve => setTimeout(resolve, 50));
    await flushPromises();
    expect(menuItems().map(item => item.textContent!.trim())).toEqual(["设为管理员", "禁言", "移出群聊", "转让群主"]);

    mocks.api.updateGroupMember.mockResolvedValue(member(BOB, "member", true));
    menuItems()
      .find(item => item.textContent!.trim() === "禁言")!
      .click();
    await flushPromises();
    expect(mocks.api.updateGroupMember).toHaveBeenCalledWith("c1", BOB.id, { muted: true });
    // 操作后重新拉取详情
    expect(mocks.api.getConversation).toHaveBeenCalledTimes(2);
  });

  it("管理员：可以改群名；对普通成员可以禁言、移出，对群主没有操作", async () => {
    setup([{ ...GROUP, myRole: "admin" }]);
    mocks.api.getConversation.mockImplementation(
      async () => ({ ...GROUP, myRole: "admin", creatorId: BOB.id, members: [member(BOB, "owner"), member(ALICE, "admin"), member(CAROL)] }) as ConversationDetail,
    );
    await mountPage("?c=c1");
    document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
    await flushPromises();
    expect(document.querySelector('button[aria-label="修改群名"]')).not.toBeNull();

    buttonOf(document.body, "群聊成员查看 3 名群成员")!.click();
    await flushPromises();
    const list = document.querySelector('aside[aria-label="群聊成员"]')!;
    expect(list.querySelector('button[aria-label="管理 Bob"]')).toBeNull();
    list.querySelector<HTMLButtonElement>('button[aria-label="管理 Carol"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    await flushPromises();
    expect(menuItems().map(item => item.textContent!.trim())).toEqual(["禁言", "移出群聊"]);
  });

  it("被设为管理员后（conversation.updated）面板立即出现管理入口", async () => {
    setup([GROUP]);
    await mountPage("?c=c1");
    document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
    await flushPromises();
    expect(document.querySelector('button[aria-label="修改群名"]')).toBeNull();

    mocks.api.getConversation.mockResolvedValue({ ...GROUP, myRole: "admin", creatorId: ALICE.id, members: [member(BOB, "owner"), member(ALICE, "admin"), member(CAROL)] });
    useConversationsStore().updated("c1");
    await flushPromises();
    expect(document.querySelector('button[aria-label="修改群名"]')).not.toBeNull();
  });

  it("普通成员：没有改群名按钮和成员操作菜单，可以邀请", async () => {
    setup([GROUP]);
    await mountPage("?c=c1");
    document.querySelector<HTMLButtonElement>('button[aria-label="会话详情"]')!.click();
    await flushPromises();

    expect(document.querySelector('button[aria-label="修改群名"]')).toBeNull();
    expect(document.querySelector('button[aria-label="邀请好友入群"]')).not.toBeNull();
    buttonOf(document.body, "群聊成员查看 3 名群成员")!.click();
    await flushPromises();
    expect(document.querySelector('button[aria-label^="管理 "]')).toBeNull();

    // 成员列表页也有邀请入口，打开邀请弹窗
    buttonOf(document.querySelector('aside[aria-label="群聊成员"]')!, "邀请")!.click();
    await flushPromises();
    expect(document.querySelector('[role="dialog"][aria-labelledby="invite-title"]')).not.toBeNull();
  });

  it("被禁言时输入框换成提示", async () => {
    setup([{ ...GROUP, canSend: false }]);
    await mountPage("?c=c1");

    expect(document.body.textContent).toContain("你已被禁言");
    expect(document.querySelector("#composer")).toBeNull();
  });

  it("conversation.updated：重新拉取会话，标题和输入框随之更新", async () => {
    setup([GROUP]);
    await mountPage("?c=c1");

    mocks.api.getConversation.mockResolvedValue({ ...GROUP, title: "新群名", canSend: false, creatorId: ALICE.id, members: [member(ALICE, "owner"), member(BOB), member(CAROL)] });
    useConversationsStore().updated("c1");
    await flushPromises();

    expect(document.querySelector("h2")!.textContent).toContain("新群名");
    expect(document.body.textContent).toContain("你已被禁言");
  });

  it("被移出群聊：提示并保持打开，已加载的消息可以继续看，不能发言、不再请求服务端", async () => {
    setup([GROUP, DIRECT]);
    await mountPage("?c=c1");
    mocks.api.listMessages.mockClear();

    useConversationsStore().removed("c1");
    await flushPromises();

    expect(document.body.textContent).toContain("你已被移出群聊“周末爬山”");
    expect(document.querySelector("h2")!.textContent).toContain("周末爬山");
    const list = document.querySelector('[aria-label="消息列表"]')!;
    expect(list.textContent).toContain("消息 2");
    expect(document.body.textContent).toContain("你已被移出该群聊");
    expect(document.querySelector("#composer")).toBeNull();

    // 刷新会话列表（服务端已不返回它）：本页面内仍保留；补齐不再请求。
    mocks.api.listConversations.mockResolvedValue([DIRECT]);
    await useConversationsStore().refresh();
    await useMessagesStore().catchUpAll();
    await flushPromises();
    expect(itemOf("周末爬山")).toBeTruthy();
    expect(mocks.api.listMessages).not.toHaveBeenCalled();

    // 切走再切回：直接显示已加载的消息，不请求详情。
    mocks.api.getConversation.mockClear();
    itemOf("Carol").querySelector("button")!.click();
    await flushPromises();
    itemOf("周末爬山").querySelector("button")!.click();
    await flushPromises();
    expect(mocks.api.getConversation).not.toHaveBeenCalledWith("c1");
    expect(document.querySelector('[aria-label="消息列表"]')!.textContent).toContain("消息 2");
  });

  it("被移出后重新被邀请：恢复正常，重新加载消息", async () => {
    setup([GROUP]);
    await mountPage("?c=c1");
    const conversations = useConversationsStore();
    conversations.removed("c1");
    await flushPromises();

    conversations.added({ ...GROUP, lastSeq: 3 });
    await flushPromises();

    expect(conversations.kickedIds.has("c1")).toBe(false);
    expect(useMessagesStore().stateOf("c1").readOnly).toBeFalsy();
  });

  it("自己退出群聊：关闭会话、从列表中去掉，不提示被移出", async () => {
    setup([GROUP, DIRECT]);
    await mountPage("?c=c1");
    mocks.api.removeGroupMember.mockResolvedValue(null);

    await useConversationsStore().leaveGroup("c1");
    await flushPromises();

    expect(document.querySelector('ul[aria-label="会话列表"]')!.textContent).not.toContain("周末爬山");
    expect(document.body.textContent).not.toContain("你已被移出");
  });
});

describe("聊天页：粘贴、拖拽图片和文件到输入框", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("粘贴的图片和文件先放在输入框上方，点发送后与文字一起发出", async () => {
    const sendAttachment = await openChat();
    const composer = document.querySelector<HTMLTextAreaElement>("#composer")!;

    const pasted = fire(composer, "paste", { files: [png(), pdf()] }, "clipboardData");
    await flushPromises();

    expect(pasted.defaultPrevented).toBe(true);
    expect(sendAttachment).not.toHaveBeenCalled();
    expect(stagedNames()).toEqual(["截图.png", expect.stringContaining("报告.pdf")]);

    composer.value = "看看这个";
    composer.dispatchEvent(new Event("input"));
    await flushPromises();
    buttonOf(document, "发送")!.click();
    await flushPromises();

    expect(sendAttachment.mock.calls.map(call => call[1])).toEqual([expect.objectContaining({ kind: "image", width: 800, height: 600 }), expect.objectContaining({ kind: "file" })]);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ content: "看看这个" }));
    expect(stagedNames()).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("只有图片、没有文字也能发送；可以移除某一项；只粘贴文字时照常粘贴", async () => {
    const sendAttachment = await openChat();
    const composer = document.querySelector("#composer")!;
    expect(buttonOf(document, "发送")!.disabled).toBe(true);

    fire(composer, "paste", { files: [png(), pdf()] }, "clipboardData");
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[aria-label="移除 报告.pdf"]')!.click();
    await flushPromises();
    expect(stagedNames()).toEqual(["截图.png"]);
    expect(buttonOf(document, "发送")!.disabled).toBe(false);

    const text = fire(composer, "paste", { files: [] }, "clipboardData");
    expect(text.defaultPrevented).toBe(false);

    buttonOf(document, "发送")!.click();
    await flushPromises();
    expect(sendAttachment).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("拖拽文件到会话区域：显示提示，松开后放进输入框；SVG 作为文件", async () => {
    const sendAttachment = await openChat();
    const main = document.querySelector("main")!;

    fire(main, "dragenter", { types: ["Files"], files: [] }, "dataTransfer");
    await flushPromises();
    expect(main.textContent).toContain("松开添加到输入框");

    const dropped = fire(main, "drop", { types: ["Files"], files: [svg(), png()] }, "dataTransfer");
    await flushPromises();

    expect(dropped.defaultPrevented).toBe(true);
    expect(main.textContent).not.toContain("松开添加到输入框");
    expect(sendAttachment).not.toHaveBeenCalled();
    expect(stagedNames()).toEqual([expect.stringContaining("图标.svg"), "截图.png"]);
  });

  it("拖拽的不是文件（如选中的文字）时不处理；超过大小的文件提示后跳过", async () => {
    await openChat();
    const main = document.querySelector("main")!;

    fire(main, "dragenter", { types: ["text/plain"], files: [] }, "dataTransfer");
    await flushPromises();
    expect(main.textContent).not.toContain("松开添加到输入框");

    const huge = new File([new Uint8Array(1)], "大图.png", { type: "image/png" });
    Object.defineProperty(huge, "size", { value: 11 * 1024 * 1024 });
    fire(main, "drop", { types: ["Files"], files: [huge] }, "dataTransfer");
    await flushPromises();
    expect(stagedNames()).toEqual([]);
    expect(document.body.textContent).toContain("超过 10 MB");
  });
});

const imageFile = (id: string, thumbnailUrl: string | null) => ({
  id,
  name: id + ".png",
  size: 1000,
  contentType: "image/png",
  width: 800,
  height: 600,
  url: `https://files/${id}`,
  urlExpiresAt: iso(-60),
  thumbnailUrl,
});

/** 图片查看器当前显示的图片地址。 */
const shown = () => document.querySelector(".el-image-viewer__img")!.getAttribute("src");

describe("图片缩略图（P3-02）", () => {
  it("有缩略图时显示缩略图，没有时显示原图；点击用图片查看器打开原图", async () => {
    setup();
    mocks.api.listMessages.mockResolvedValue({
      rows: [message(1, { type: "image", content: "", file: imageFile("f1", "https://files/f1.thumb.webp") }), message(2, { type: "image", content: "", file: imageFile("f2", null) })],
      hasMore: false,
      nextCursor: null,
    });
    await mountPage("?c=c1");

    const images = Array.from(document.querySelectorAll<HTMLImageElement>(".el-image img"));
    expect(images.map(img => img.getAttribute("src"))).toEqual(["https://files/f1.thumb.webp", "https://files/f2"]);
    expect(document.querySelector('a[target="_blank"] img')).toBeNull();

    images[0]!.click();
    await flushPromises();
    const viewer = document.querySelector(".el-image-viewer__wrapper");
    expect(viewer).not.toBeNull();
    expect(viewer!.querySelector<HTMLImageElement>(".el-image-viewer__img")!.getAttribute("src")).toBe("https://files/f1");
  });

  it("图片加载失败时重新获取地址，缩略图与查看器里的原图一起更新", async () => {
    setup();
    mocks.api.listMessages.mockResolvedValue({ rows: [message(1, { type: "image", content: "", file: imageFile("f1", "https://files/old.thumb.webp") })], hasMore: false, nextCursor: null });
    mocks.api.getFileUrl.mockResolvedValue({ url: "https://files/new", expiresAt: iso(-120), thumbnailUrl: "https://files/new.thumb.webp" });
    await mountPage("?c=c1");

    document.querySelector<HTMLImageElement>(".el-image img")!.dispatchEvent(new Event("error"));
    await flushPromises();

    expect(mocks.api.getFileUrl).toHaveBeenCalledWith("f1");
    expect(document.querySelector(".el-image img")!.getAttribute("src")).toBe("https://files/new.thumb.webp");
    document.querySelector<HTMLImageElement>(".el-image img")!.click();
    await flushPromises();
    expect(document.querySelector(".el-image-viewer__img")!.getAttribute("src")).toBe("https://files/new");
  });

  it("查看器可以左右切换会话里的全部图片，从点开的那张开始，到两端不循环", async () => {
    setup();
    const recalled = { by: BOB, at: iso(1) };
    mocks.api.listMessages.mockResolvedValue({
      rows: [
        message(1, { type: "image", content: "", file: imageFile("f1", "https://files/f1.thumb.webp") }),
        message(2),
        message(3, { type: "image", content: "", file: null, recall: recalled }),
        message(4, { type: "image", content: "", file: imageFile("f4", null) }),
        message(5, { type: "image", content: "", file: imageFile("f5", "https://files/f5.thumb.webp") }),
      ],
      hasMore: false,
      nextCursor: null,
    });
    await mountPage("?c=c1");

    const images = document.querySelectorAll<HTMLImageElement>(".el-image img");
    expect(images).toHaveLength(3);
    images[1]!.click();
    await flushPromises();
    expect(shown()).toBe("https://files/f4");

    document.querySelector<HTMLElement>(".el-image-viewer__next")!.click();
    await flushPromises();
    expect(shown()).toBe("https://files/f5");
    // 最后一张：“下一张”禁用，点了也不回到第一张。
    const next = document.querySelector<HTMLElement>(".el-image-viewer__next")!;
    expect(next.className).toContain("is-disabled");
    next.click();
    await flushPromises();
    expect(shown()).toBe("https://files/f5");

    document.querySelector<HTMLElement>(".el-image-viewer__prev")!.click();
    document.querySelector<HTMLElement>(".el-image-viewer__prev")!.click();
    await flushPromises();
    expect(shown()).toBe("https://files/f1");
  });
});

/** 在输入框里输入文字，光标放在末尾。 */
async function typeInComposer(text: string) {
  const input = document.querySelector<HTMLTextAreaElement>("#composer")!;
  input.value = text;
  input.selectionStart = input.selectionEnd = text.length;
  input.dispatchEvent(new Event("input"));
  await flushPromises();
  return input;
}
/** 弹出的成员列表中各项的昵称。 */
const mentionOptions = () => Array.from(document.querySelectorAll('[aria-label="选择要 @ 的成员"] [role="option"]')).map(li => li.querySelectorAll("span")[1]!.textContent);

describe("@提及（P3-03）", () => {
  it("群聊输入 @ 弹出其他成员并按输入筛选，回车插入“@昵称 ”，发送时带上 mentions", async () => {
    setup([GROUP]);
    mocks.send.mockReturnValue(new Promise(() => {}));
    await mountPage();

    await typeInComposer("@");
    expect(mentionOptions()).toEqual(["Bob", "Carol"]);
    const input = await typeInComposer("下午 @ca");
    expect(mentionOptions()).toEqual(["Carol"]);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushPromises();
    expect(input.value).toBe("下午 @Carol ");
    expect(mentionOptions()).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled(); // 回车用来选成员，不发送

    await typeInComposer("下午 @Carol 出发");
    buttonOf(document, "发送")!.click();
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ content: "下午 @Carol 出发", mentions: [CAROL.id] }));
  });

  it("上下键切换、Esc 关闭；私聊不弹出", async () => {
    setup([GROUP, DIRECT]);
    await mountPage("?c=c1");
    const input = await typeInComposer("@");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await flushPromises();
    expect(document.querySelector('[role="option"][aria-selected="true"]')!.textContent).toContain("Carol");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(mentionOptions()).toEqual([]);
    await typeInComposer("@B"); // 同一个 @ 继续输入，不再弹出
    expect(mentionOptions()).toEqual([]);

    itemOf("Carol").querySelector("button")!.click();
    await flushPromises();
    await typeInComposer("@");
    expect(mentionOptions()).toEqual([]);
  });

  it("提及我的片段与整条消息高亮，提及别人的只有强调色", async () => {
    setup([GROUP]);
    mocks.api.listMessages.mockResolvedValue({
      rows: [message(1, { content: "@Alice 看这里", mentions: [ALICE.id] }), message(2, { content: "@Carol 你呢", mentions: [CAROL.id] })],
      hasMore: false,
      nextCursor: null,
    });
    await mountPage();

    const mentions = Array.from(document.querySelectorAll<HTMLElement>('[aria-label="消息列表"] .mention'));
    expect(mentions.map(m => [m.textContent, m.classList.contains("text-primary-700")])).toEqual([
      ["@Alice", true],
      ["@Carol", false],
    ]);
    expect(mentions[0]!.parentElement!.className).toContain("bg-amber-50");
    expect(mentions[1]!.parentElement!.className).not.toContain("bg-amber-50");
    expect(mentions[0]!.parentElement!.textContent).toBe("@Alice 看这里");
  });

  it("会话列表：别的会话有人@我时显示“[有人@我]”，打开后消失", async () => {
    setup([GROUP, summary({ id: "c3", title: "项目组", lastSeq: 1, unreadCount: 1, mentionedMe: true, lastMessageAt: iso(1) })]);
    mocks.api.markRead.mockResolvedValue({ conversationId: "c3", lastReadSeq: 1, unreadCount: 0 });
    await mountPage("?c=c1");
    expect(itemOf("项目组").textContent).toContain("[有人@我]");
    expect(itemOf("周末爬山").textContent).not.toContain("[有人@我]");

    itemOf("项目组").querySelector("button")!.click();
    await flushPromises();
    expect(itemOf("项目组").textContent).not.toContain("[有人@我]");
    expect(useConversationsStore().conversations.find(c => c.id === "c3")!.mentionedMe).toBe(false);
  });

  it("收到提及我的新消息时标记；撤回未读的提及后按服务端结果更新", async () => {
    setup([GROUP, summary({ id: "c3", title: "项目组", lastSeq: 1, lastMessageAt: iso(1) })]);
    await mountPage("?c=c1");
    const store = useConversationsStore();
    const c3 = () => store.conversations.find(c => c.id === "c3")!;

    store.receive(message(2, { conversationId: "c3", content: "@Carol", mentions: [CAROL.id] }));
    expect(c3().mentionedMe).toBe(false);
    store.receive(message(3, { conversationId: "c3", content: "@Alice", mentions: [ALICE.id] }));
    expect(c3().mentionedMe).toBe(true);
    await flushPromises();
    expect(itemOf("项目组").textContent).toContain("[有人@我]");

    mocks.api.getConversation.mockResolvedValueOnce({ ...c3(), mentionedMe: false, creatorId: ALICE.id, members: [] });
    store.applyRecall(message(3, { conversationId: "c3", content: "", recall: { by: BOB, at: iso(0) } }));
    await flushPromises();
    expect(mocks.api.getConversation).toHaveBeenLastCalledWith("c3");
    expect(c3().mentionedMe).toBe(false);
  });
});

describe("从 @ 通知定位到消息（P3-04）", () => {
  it("目标消息不在已加载的范围时向上加载历史，然后高亮它", async () => {
    setup([GROUP]);
    // 最新一页是 30、31；向上翻一页得到 5、6（目标）；补齐（after）没有更新的消息。
    mocks.api.listMessages.mockImplementation(async (_id: string, params?: { before?: number; after?: number }) => {
      if (params?.before) return { rows: [message(5, { content: "@Alice 目标" }), message(6)], hasMore: false, nextCursor: null };
      if (params?.after) return { rows: [], hasMore: false, nextCursor: null };
      return { rows: [message(30), message(31)], hasMore: true, nextCursor: "30" };
    });
    useNotificationsStore().jumpTarget = { conversationId: "c1", messageId: "m5", seq: 5 };
    await mountPage("?c=c1");

    await vi.waitFor(() => expect(document.querySelector('[data-message-id="m5"]')!.className).toContain("shadow-[0_0_0_3px"));
    expect(mocks.api.listMessages).toHaveBeenCalledWith("c1", expect.objectContaining({ before: 30 }));
    expect(useNotificationsStore().jumpTarget).toBeNull();
  });
});

const bubble = () => document.querySelector('[data-test="ai-streaming"]');

describe("AI 助手（P3-06）", () => {
  const AI = { id: AI_ASSISTANT_ID, username: "ai_assistant", displayName: "AI 助手", avatarUrl: null, isBot: true };
  const AI_CHAT = summary({ id: "c3", type: "direct", title: null, peer: AI, memberCount: 2, lastSeq: 2, lastMessageAt: iso(3) });

  it("未启用时没有入口", async () => {
    setup();
    await mountPage();
    expect(document.querySelector('[data-test="ai-entry"]')).toBeNull();
  });

  it("已有私聊时不显示顶部入口；流式回复逐步显示，正式消息到达后换成普通消息", async () => {
    setup([GROUP, AI_CHAT]);
    useAiStore().assistantId = AI_ASSISTANT_ID;
    mocks.api.listMessages.mockResolvedValue({ rows: [message(1, { conversationId: "c3", sender: ALICE, content: "你好" })], hasMore: false, nextCursor: null });
    const wrapper = await mountPage("?c=c1");

    // 已经聊过：私聊在会话列表里（带“机器人”标签、AI 头像），顶部入口不再重复显示。
    expect(document.querySelector('[data-test="ai-entry"]')).toBeNull();
    expect(itemOf("AI 助手").textContent).toContain("机器人");
    itemOf("AI 助手").querySelector("button")!.click();
    await flushPromises();
    expect(wrapper.vm.$route.fullPath).toBe("/?c=c3");
    // AI 私聊的详情里没有好友操作。
    expect(document.body.textContent).toContain("回答由大模型生成");

    const ai = useAiStore();
    ai.started({ conversationId: "c3", triggerMessageId: "m1" });
    await flushPromises();
    expect(bubble()!.textContent).toContain("AI 助手正在回复…");
    ai.delta({ conversationId: "c3", triggerMessageId: "m1", text: "你好，有什么" });
    await flushPromises();
    expect(bubble()!.textContent).toContain("你好，有什么");

    const reply = message(2, { conversationId: "c3", sender: AI, clientMessageId: "ai:m1", content: "你好，有什么可以帮你？" });
    useMessagesStore().receive(reply);
    ai.messageArrived(reply);
    await flushPromises();
    expect(bubble()).toBeNull();
    expect(document.body.textContent).toContain("你好，有什么可以帮你？");
  });

  it("没有私聊时创建后打开", async () => {
    setup([GROUP]);
    useAiStore().assistantId = AI_ASSISTANT_ID;
    mocks.api.createDirect.mockResolvedValue({ ...AI_CHAT, lastSeq: 0, lastMessageAt: null, creatorId: ALICE.id, members: [member(ALICE, "owner"), member(AI)] });
    const wrapper = await mountPage("?c=c1");
    document.querySelector<HTMLButtonElement>('[data-test="ai-entry"]')!.click();
    await flushPromises();
    expect(mocks.api.createDirect).toHaveBeenCalledWith(AI_ASSISTANT_ID);
    expect(wrapper.vm.$route.fullPath).toBe("/?c=c3");
  });
});
