// “消息”标签（会话列表）里与撤回、@ 相关的显示：“[有人@我]”、撤回后的摘要。
import type { ConversationSummary } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import MessagesTab from "../../app/(tabs)/index";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useDraftsStore } from "../../src/stores/drafts";
import { useMessagesStore } from "../../src/stores/messages";
import { useSocketStore } from "../../src/stores/socket";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), listConversations: jest.fn(), getConversation: jest.fn(), removeGroupMember: jest.fn(), markRead: jest.fn() }));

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
    await fireEvent.press(screen.getByRole("button", { name: "新建" }));
    await fireEvent.press(screen.getByRole("button", { name: "发起群聊" }));
    expect(mockPush).toHaveBeenCalledWith("/group-create");
    expect(screen.queryByRole("button", { name: "发起群聊" })).toBeNull();
  });

  it("右上角“+”→“添加好友”进入添加好友页", async () => {
    listConversations.mockResolvedValue([group()]);
    await render(<MessagesTab />);
    await screen.findByLabelText("项目组，1 条未读");
    await fireEvent.press(screen.getByRole("button", { name: "新建" }));
    await fireEvent.press(screen.getByRole("button", { name: "添加好友" }));
    expect(mockPush).toHaveBeenCalledWith("/add-friend");
  });

  it("没有会话时空状态里的“添加好友”进入添加好友页", async () => {
    listConversations.mockResolvedValue([]);
    await render(<MessagesTab />);
    await fireEvent.press(await screen.findByRole("button", { name: "添加好友" }));
    expect(mockPush).toHaveBeenCalledWith("/add-friend");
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

describe("连接与加载状态", () => {
  afterEach(() => useSocketStore.setState({ status: "idle", disconnected: false }));

  it("首次连接中标题旁显示“收取中”（超过 2 秒也不说“未连接”），连上后消失", async () => {
    listConversations.mockResolvedValue([group()]);
    useSocketStore.setState({ status: "connecting", disconnected: true });
    await render(<MessagesTab />);
    expect(screen.getByText("收取中")).toBeTruthy();
    expect(screen.queryByText("未连接")).toBeNull();
    await act(async () => useSocketStore.setState({ status: "connected", disconnected: false }));
    expect(screen.queryByText("收取中")).toBeNull();
  });

  it("首次加载列表时显示占位行和“收取中”，不显示空状态", async () => {
    listConversations.mockReturnValue(new Promise(() => {}));
    useSocketStore.setState({ status: "connected" });
    await render(<MessagesTab />);
    expect(screen.getByLabelText("会话加载中")).toBeTruthy();
    expect(screen.getByText("收取中")).toBeTruthy();
    expect(screen.queryByText("还没有会话")).toBeNull();
  });

  it("连接失败超过 2 秒显示“未连接”和断线横幅，点“重试”重新连接", async () => {
    listConversations.mockResolvedValue([group()]);
    const connect = jest.fn();
    const disconnect = jest.fn();
    useSocketStore.setState({ status: "reconnecting", disconnected: true, connect, disconnect });
    await render(<MessagesTab />);
    expect(screen.getByText("未连接")).toBeTruthy();
    expect(screen.getByText("网络连接已断开，正在重连…")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "重试连接" }));
    expect(disconnect).toHaveBeenCalled();
    expect(connect).toHaveBeenCalled();
  });
});

describe("加载失败", () => {
  it("首次加载失败：显示“会话加载失败”，点“重试”再加载", async () => {
    listConversations.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([group()]);
    await render(<MessagesTab />);
    expect(await screen.findByText("会话加载失败")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByLabelText("项目组，1 条未读")).toBeTruthy();
  });
});

describe("会话行", () => {
  it("群聊显示成员数；有草稿时摘要换成红色“[草稿]”；有发送失败的消息时显示失败标记", async () => {
    listConversations.mockResolvedValue([group({ mentionedMe: false }), group({ id: "g2", title: "闲聊", mentionedMe: false })]);
    useDraftsStore.setState({ userId: "me", items: { g1: { text: "明天见", at: Date.now() } } });
    useMessagesStore.setState({
      byConversation: {
        g2: {
          status: "ready",
          messages: [],
          pending: [{ clientMessageId: "c1", content: "hi", mentions: [], attachment: null, createdAt: "2026-02-01T00:00:00Z", state: "failed", error: null }],
          hasMoreBefore: false,
          loadingBefore: false,
          readOnly: false,
        },
      },
    });
    await render(<MessagesTab />);
    await screen.findByLabelText("项目组，1 条未读");
    expect(screen.getAllByText("(3)")).toHaveLength(2);
    expect(screen.getByText("[草稿]", { exact: false })).toBeTruthy();
    expect(screen.getByText("明天见", { exact: false })).toBeTruthy();
    expect(screen.getAllByLabelText("发送失败")).toHaveLength(1);
  });

  it("搜索按名称过滤，没有结果时提示，清空后恢复", async () => {
    listConversations.mockResolvedValue([group(), group({ id: "g2", title: "闲聊" })]);
    await render(<MessagesTab />);
    await screen.findByLabelText("项目组，1 条未读");
    await fireEvent.changeText(screen.getByLabelText("搜索会话"), "闲");
    expect(screen.queryByLabelText("项目组，1 条未读")).toBeNull();
    expect(screen.getByLabelText("闲聊，1 条未读")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("搜索会话"), "不存在");
    expect(screen.getByText("没有名称包含“不存在”的会话")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "清空搜索" }));
    expect(screen.getByLabelText("项目组，1 条未读")).toBeTruthy();
  });
});

describe("长按会话", () => {
  it("有未读：弹出面板，“标为已读”清掉未读数", async () => {
    listConversations.mockResolvedValue([group()]);
    jest.mocked(api.markRead).mockResolvedValue(null as never);
    await render(<MessagesTab />);
    await fireEvent(await screen.findByLabelText("项目组，1 条未读"), "longPress");
    await fireEvent.press(screen.getByRole("button", { name: "标为已读" }));
    expect(await screen.findByLabelText("项目组，0 条未读")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull();
  });

  it("没有可用操作（已经没有未读）：不弹出面板", async () => {
    listConversations.mockResolvedValue([group({ unreadCount: 0, mentionedMe: false })]);
    await render(<MessagesTab />);
    await fireEvent(await screen.findByLabelText("项目组，0 条未读"), "longPress");
    expect(screen.queryByRole("button", { name: "取消" })).toBeNull();
  });
});
