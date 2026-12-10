// “消息”标签（会话列表）里与撤回、@ 相关的显示：“[有人@我]”、撤回后的摘要。
import type { ConversationSummary } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import MessagesTab from "../../app/(tabs)/index";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useSocketStore } from "../../src/stores/socket";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), listConversations: jest.fn(), getConversation: jest.fn(), removeGroupMember: jest.fn() }));

const listConversations = jest.mocked(api.listConversations);
const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };

const group = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g1",
  type: "group",
  title: "项目组",
  peer: null,
  memberCount: 3,
  lastSeq: 2,
  lastMessage: { seq: 2, senderId: "u-bob", senderName: "Bob", type: "text", content: "@我 开会了", createdAt: "2026-02-01T00:00:00Z", recalledBy: null, recalledByName: null },
  lastMessageAt: "2026-02-01T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  canSend: true,
  unreadCount: 1,
  myRole: "member",
  mentionedMe: true,
  ...extra,
});

beforeEach(() => {
  resetAllStores();
  listConversations.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
});

describe("会话列表", () => {
  it("有人 @ 了我且未读：摘要前显示“[有人@我]”；没有提及的会话不显示", async () => {
    listConversations.mockResolvedValue([group(), group({ id: "g2", title: "闲聊", mentionedMe: false })]);
    await render(<MessagesTab />);
    expect(await screen.findByLabelText("项目组，1 条未读")).toBeTruthy();
    expect(screen.getAllByText("[有人@我]", { exact: false })).toHaveLength(1);
  });

  it("读过之后（本地标为已读）“[有人@我]”消失", async () => {
    listConversations.mockResolvedValue([group()]);
    await render(<MessagesTab />);
    await screen.findByText("[有人@我]", { exact: false });
    await act(async () => useConversationsStore.getState().readElsewhere({ conversationId: "g1", lastReadSeq: 2, unreadCount: 0 }));
    expect(screen.queryByText("[有人@我]", { exact: false })).toBeNull();
  });

  it("最近一条被撤回：摘要显示撤回提示", async () => {
    listConversations.mockResolvedValue([group({ mentionedMe: false, unreadCount: 0 })]);
    await render(<MessagesTab />);
    await screen.findByLabelText("项目组，0 条未读");
    await act(async () => useConversationsStore.getState().applyRecall({ id: "m2", conversationId: "g1", seq: 2, sender: BOB, recall: { by: BOB, at: "2026-02-01T00:01:00Z" } } as never));
    expect(await screen.findByText("Bob 撤回了一条消息", { exact: false })).toBeTruthy();
  });
});

describe("发起群聊入口与群变化", () => {
  it("右上角“+”→“发起群聊”进入建群页", async () => {
    listConversations.mockResolvedValue([]);
    await render(<MessagesTab />);
    await fireEvent.press(screen.getByRole("button", { name: "更多操作" }));
    await fireEvent.press(screen.getByRole("button", { name: "发起群聊" }));
    expect(mockPush).toHaveBeenCalledWith("/group-create");
    expect(screen.queryByRole("button", { name: "发起群聊" })).toBeNull();
  });

  it("群名变化（conversation.updated）实时反映；自己退群后这个群从列表消失", async () => {
    listConversations.mockResolvedValue([group()]);
    jest.mocked(api.getConversation).mockResolvedValue({ ...group({ title: "新群名" }), creatorId: "u-bob", members: [] });
    jest.mocked(api.removeGroupMember).mockResolvedValue(null);
    await render(<MessagesTab />);
    await screen.findByLabelText("项目组，1 条未读");
    await act(async () => useConversationsStore.getState().updated("g1"));
    expect(await screen.findByLabelText("新群名，1 条未读")).toBeTruthy();
    await act(async () => useConversationsStore.getState().leaveGroup("g1"));
    expect(screen.queryByLabelText("新群名，1 条未读")).toBeNull();
    expect(screen.getByText("还没有会话")).toBeTruthy();
  });
});

describe("顶部通知栏", () => {
  afterEach(() => useSocketStore.setState({ status: "idle", disconnected: false }));

  it("首次连接中显示“连接中…”（超过 2 秒也不说“已断开”），连上后消失", async () => {
    listConversations.mockResolvedValue([group()]);
    useSocketStore.setState({ status: "connecting", disconnected: true });
    await render(<MessagesTab />);
    expect(screen.getByText("连接中…")).toBeTruthy();
    await act(async () => useSocketStore.setState({ status: "connected", disconnected: false }));
    expect(screen.queryByText("连接中…")).toBeNull();
  });

  it("首次加载列表时只在通知栏提示“加载中…”", async () => {
    listConversations.mockReturnValue(new Promise(() => {}));
    useSocketStore.setState({ status: "connected" });
    await render(<MessagesTab />);
    expect(screen.getByText("加载中…")).toBeTruthy();
    expect(screen.queryByText("还没有会话")).toBeNull();
  });

  it("连接失败超过 2 秒显示“连接已断开”", async () => {
    listConversations.mockResolvedValue([group()]);
    useSocketStore.setState({ status: "reconnecting", disconnected: true });
    await render(<MessagesTab />);
    expect(screen.getByText("连接已断开，正在重连…")).toBeTruthy();
  });
});
