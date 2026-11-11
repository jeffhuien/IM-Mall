import { ErrorCode } from "@im-mall/api-client";
import { ApiError, type ConversationDetail, type ConversationSummary, type Message } from "@im-mall/im-core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import ChatPage from "../src/pages/index.vue";

const ALICE = { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice" };
const BOB = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob" };
const CAROL = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "Carol" };
const NOW = Date.now();
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString().replace("Z", "000Z");

const { mocks } = vi.hoisted(() => ({
  mocks: {
    api: { listConversations: vi.fn(), getConversation: vi.fn(), listMessages: vi.fn(), createDirect: vi.fn(), createGroup: vi.fn() },
    send: vi.fn(),
  },
}));

vi.mock("~/api/client", async () => {
  const { createConversationStore, createMessageStore } = await import("@im-mall/im-core");
  const conversationStore = createConversationStore(mocks.api as never);
  return {
    auth: {
      getSnapshot: () => ({ status: "authenticated", user: { ...ALICE, email: null } }),
      subscribe: () => () => {},
    },
    conversationsApi: mocks.api,
    conversationStore,
    messageStore: createMessageStore(mocks.api as never, { send: mocks.send, onSent: sent => conversationStore.applyMessage(sent) }),
    realtime: { getSnapshot: () => ({ status: "connected" }), subscribe: () => () => {} },
  };
});

function summary(overrides: Partial<ConversationSummary>): ConversationSummary {
  return { id: "c1", type: "group", title: "周末爬山", peer: null, memberCount: 3, lastSeq: 0, lastMessage: null, lastMessageAt: null, createdAt: iso(500), canSend: true, ...overrides };
}

function message(seq: number, overrides: Partial<Message> = {}): Message {
  return { id: "m" + seq, conversationId: "c1", seq, sender: BOB, clientMessageId: "cm" + seq, content: "消息 " + seq, createdAt: iso(60 - seq), ...overrides };
}

const GROUP = summary({ id: "c1", lastSeq: 2, lastMessageAt: iso(58), lastMessage: { seq: 2, senderId: BOB.id, senderName: "Bob", content: "消息 2", createdAt: iso(58) } });
const DIRECT = summary({
  id: "c2",
  type: "direct",
  title: null,
  peer: CAROL,
  memberCount: 2,
  lastSeq: 1,
  lastMessageAt: iso(5),
  lastMessage: { seq: 1, senderId: ALICE.id, senderName: "Alice", content: "第一行\n第二行", createdAt: iso(5) },
});

function setup(rows: ConversationSummary[] = [GROUP, DIRECT]) {
  mocks.api.listConversations.mockResolvedValue(rows);
  mocks.api.getConversation.mockImplementation(async (id: string) => ({ ...rows.find(r => r.id === id)!, creatorId: ALICE.id, members: [ALICE, BOB, CAROL] }) as ConversationDetail);
  mocks.api.listMessages.mockResolvedValue({ rows: [message(1), message(2)], hasMore: false, nextCursor: null });
}

afterEach(async () => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  // mock 里的 store 是模块级单例，清空它们，避免状态在用例之间残留（与退出登录时相同）
  const client = await import("~/api/client");
  client.conversationStore.clear();
  client.messageStore.clear();
});

async function mountPage(query = "") {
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

  it("?c= 指定的会话（含没有消息、不在列表中的私聊）直接打开", async () => {
    const empty = summary({ id: "c9", type: "direct", title: null, peer: BOB, memberCount: 2 });
    setup([GROUP]);
    mocks.api.getConversation.mockResolvedValue({ ...empty, creatorId: ALICE.id, members: [ALICE, BOB] });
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

  it("无权限（404000）显示提示并刷新会话列表", async () => {
    setup([GROUP]);
    mocks.api.getConversation.mockRejectedValue(new ApiError(404, ErrorCode.NOT_FOUND, "会话不存在"));
    await mountPage("?c=someone-elses");

    expect(document.body.textContent).toContain("会话不存在或你不是成员");
    // 同时刷新会话列表（与页面加载时的刷新合并为一次请求）
    expect(mocks.api.listConversations).toHaveBeenCalled();
  });

  it("没有会话时提示添加好友", async () => {
    setup([]);
    await mountPage();

    expect(document.body.textContent).toContain("还没有会话");
    expect(document.body.textContent).toContain("去添加好友");
  });
});
