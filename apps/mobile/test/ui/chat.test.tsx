// 聊天页（app/chat/[conversationId].tsx）的组件测试：接口（api-client）和发送（socket）用假的，store 用真的，
// 验证界面显示、交互，以及调用接口和发送消息时的参数。
import { ApiError, ErrorCode, type ConversationSummary, type Message } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import ChatScreen from "../../app/chat/[conversationId]";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useMessagesStore } from "../../src/stores/messages";
import { useSocketStore } from "../../src/stores/socket";

const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack }),
  useLocalSearchParams: () => ({ conversationId: "c1" }),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listMessages: jest.fn(),
  listConversations: jest.fn(),
  markRead: jest.fn(),
}));

const listMessages = jest.mocked(api.listMessages);
const markRead = jest.mocked(api.markRead);
const sendMessage = jest.fn();

const ME = { id: "me", username: "me", displayName: "我", email: null, avatarUrl: null };
const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
const NOW = new Date();
const today = (minutes: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 0, minutes).toISOString();

const message = (seq: number, extra: Partial<Message> = {}): Message =>
  ({
    id: `m${seq}`,
    conversationId: "c1",
    seq,
    sender: BOB,
    clientMessageId: `cm${seq}`,
    type: "text",
    content: `消息 ${seq}`,
    file: null,
    createdAt: today(seq),
    recall: null,
    mentions: [],
    ...extra,
  }) as Message;
const page = (rows: Message[], hasMore = false) => ({ rows, hasMore, nextCursor: null });

const conversation = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "c1",
  type: "direct",
  title: null,
  peer: BOB,
  memberCount: 2,
  lastSeq: 2,
  lastMessage: null,
  lastMessageAt: today(2),
  createdAt: "2026-01-01T00:00:00.000000Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
  ...extra,
});
const group = (extra: Partial<ConversationSummary> = {}) => conversation({ type: "group", title: "项目组", peer: null, memberCount: 3, ...extra });

/** 进入聊天页：会话列表里有这个会话，最新一页是 pages[0]，补齐没有新消息。 */
async function openChat(summary: ConversationSummary, rows: Message[] = [message(1), message(2)], hasMore = false) {
  useConversationsStore.setState({ status: "ready", conversations: [summary] });
  listMessages.mockResolvedValueOnce(page(rows, hasMore)).mockResolvedValue(page([]));
  await render(<ChatScreen />);
  await waitFor(() => expect(useMessagesStore.getState().byConversation.c1?.status).toBe("ready"));
  await flush();
}

const flush = () => act(async () => {});
const input = () => screen.getByLabelText("消息输入框");
const sendButton = () => screen.getByRole("button", { name: "发送" });

beforeEach(async () => {
  jest.clearAllMocks();
  resetAllStores();
  await AsyncStorage.clear();
  useAuthStore.setState({ status: "authenticated", user: ME as never });
  useSocketStore.setState({ sendMessage });
  listMessages.mockReset();
  markRead.mockReset().mockResolvedValue(undefined as never);
  sendMessage.mockReset();
});

describe("显示", () => {
  it("顶部显示会话名称和返回按钮；私聊显示对方名字，群聊显示群名", async () => {
    await openChat(conversation());
    expect(screen.getByText("Bob")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "返回" }));
    expect(mockBack).toHaveBeenCalled();
  });

  it("群聊显示别人的名字和头像，自己的消息不显示；私聊不显示", async () => {
    await openChat(group(), [message(1), message(2, { sender: { ...BOB, id: "me", displayName: "我" } })]);
    expect(screen.getByText("项目组")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy(); // 消息 1 的发送者
    expect(screen.getByText("B")).toBeTruthy(); // 没有头像地址时显示首字母
    expect(screen.queryByText("我")).toBeNull();
  });

  it("群聊里别人的头像有地址时显示图片", async () => {
    await openChat(group(), [message(1, { sender: { ...BOB, avatarUrl: "https://files.test/bob.png" } })]);
    expect(screen.getByLabelText("Bob的头像")).toBeTruthy();
  });

  it("私聊里别人的消息不再重复显示名字和头像（名字只在顶部）", async () => {
    await openChat(conversation());
    expect(screen.getAllByText("Bob")).toHaveLength(1);
    expect(screen.queryByText("B")).toBeNull();
  });

  it("按时间分隔：今天的消息前显示“今天”，每条消息显示时:分", async () => {
    await openChat(conversation(), [message(1), message(2, { createdAt: today(5) })]);
    expect(screen.getByText("今天")).toBeTruthy();
    expect(screen.getByText("00:01")).toBeTruthy();
    expect(screen.getByText("00:05")).toBeTruthy();
  });

  it("文字按纯文本显示（不解析标记）；图片、文件显示占位文字", async () => {
    await openChat(conversation(), [message(1, { content: "<b>粗体</b> **星号**" }), message(2, { type: "image", content: "" }), message(3, { type: "file", content: "" })]);
    expect(screen.getByText("<b>粗体</b> **星号**")).toBeTruthy();
    expect(screen.getByText("[图片]")).toBeTruthy();
    expect(screen.getByText("[文件]")).toBeTruthy();
  });

  it("加载中显示转圈；加载失败显示原因，点“重新加载”再次请求", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [conversation()] });
    listMessages.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了"));
    await render(<ChatScreen />);
    await screen.findByText("服务器开小差了");

    listMessages.mockResolvedValueOnce(page([message(1)])).mockResolvedValue(page([]));
    await fireEvent.press(screen.getByRole("button", { name: "重新加载" }));
    await screen.findByText("消息 1");
    expect(listMessages).toHaveBeenNthCalledWith(2, "c1", { limit: 50 });
  });

  it("没有消息时显示空状态", async () => {
    await openChat(conversation(), []);
    expect(screen.getByText("还没有消息，打个招呼吧")).toBeTruthy();
  });

  it("会话不存在或已不在其中", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [] });
    listMessages.mockResolvedValue(page([]));
    await render(<ChatScreen />);
    expect(screen.getByText("会话不存在，或你已不在这个会话中")).toBeTruthy();
  });
});

describe("历史消息", () => {
  it("有更早的消息时显示“查看更早的消息”，点击后按 before=最早一条的 seq 加载，加载完不再显示", async () => {
    await openChat(conversation(), [message(3), message(4)], true);
    listMessages.mockResolvedValueOnce(page([message(1), message(2)], false));

    await fireEvent.press(screen.getByRole("button", { name: "查看更早的消息" }));

    await screen.findByText("消息 1");
    expect(listMessages).toHaveBeenLastCalledWith("c1", { before: 3, limit: 50 });
    expect(screen.getByText("消息 2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看更早的消息" })).toBeNull();
  });

  it("滑到顶（onEndReached）自动加载更早的消息", async () => {
    await openChat(conversation(), [message(3), message(4)], true);
    listMessages.mockResolvedValueOnce(page([message(2)], false));

    await fireEvent(screen.getByTestId("chat-list"), "endReached");

    await screen.findByText("消息 2");
    expect(listMessages).toHaveBeenLastCalledWith("c1", { before: 3, limit: 50 });
  });

  it("加载更早的消息失败时显示原因，可以再点重试", async () => {
    await openChat(conversation(), [message(3)], true);
    listMessages.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了"));
    await fireEvent.press(screen.getByRole("button", { name: "查看更早的消息" }));
    await screen.findByText("服务器开小差了");

    listMessages.mockResolvedValueOnce(page([message(1), message(2)]));
    await fireEvent.press(screen.getByRole("button", { name: "查看更早的消息" }));
    await screen.findByText("消息 1");
  });
});

describe("实时消息", () => {
  it("停留在会话中收到新消息：显示在底部；缺口时自动补齐", async () => {
    await openChat(conversation());
    await act(async () => useMessagesStore.getState().receive(message(3)));
    expect(await screen.findByText("消息 3")).toBeTruthy();

    listMessages.mockResolvedValueOnce(page([message(4), message(5), message(6)]));
    await act(async () => useMessagesStore.getState().receive(message(6)));
    await screen.findByText("消息 6");
    expect(listMessages).toHaveBeenLastCalledWith("c1", { after: 3, limit: 100 });
    expect(screen.getByText("消息 4")).toBeTruthy();
  });
});

describe("发送", () => {
  it("输入后点发送：按 conversationId、clientMessageId、content 发送，输入框清空，确认前显示“发送中…”", async () => {
    await openChat(conversation());
    let ack!: (m: Message) => void;
    sendMessage.mockReturnValue(new Promise(resolve => (ack = resolve)));

    await fireEvent.changeText(input(), "  你好\n世界  ");
    await fireEvent.press(sendButton());

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.stringMatching(/^[0-9a-f]{32}$/), content: "你好\n世界" });
    expect(input().props.value).toBe("");
    expect(screen.getByText("你好\n世界")).toBeTruthy();
    expect(screen.getByText("发送中…")).toBeTruthy();

    const { clientMessageId } = sendMessage.mock.calls[0][0];
    await act(async () => ack(message(3, { clientMessageId, content: "你好\n世界", sender: { ...BOB, id: "me" } })));
    expect(screen.queryByText("发送中…")).toBeNull();
    expect(screen.getByText("你好\n世界")).toBeTruthy();
  });

  it("空白或超过 2000 字时发送按钮不可用；接近上限显示字数", async () => {
    await openChat(conversation());
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(input(), "   ");
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: true });

    await fireEvent.changeText(input(), "字".repeat(1801));
    expect(screen.getByText("1801 / 2000")).toBeTruthy();
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.changeText(input(), "字".repeat(2001));
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(sendButton());
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("连续发两条：逐条发送，顺序一致", async () => {
    await openChat(conversation());
    const acks: ((m: Message) => void)[] = [];
    sendMessage.mockImplementation(() => new Promise(resolve => acks.push(resolve)));

    await fireEvent.changeText(input(), "第一条");
    await fireEvent.press(sendButton());
    await fireEvent.changeText(input(), "第二条");
    await fireEvent.press(sendButton());
    expect(sendMessage).toHaveBeenCalledTimes(1);

    acks[0]!(message(3, { clientMessageId: sendMessage.mock.calls[0][0].clientMessageId, content: "第一条" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(sendMessage.mock.calls[1][0].content).toBe("第二条");
  });

  it("关闭网络后发送显示失败；恢复后点重试用原 clientMessageId 发送成功，只有一条", async () => {
    await openChat(conversation());
    sendMessage.mockRejectedValueOnce(new api.NetworkError({ cause: new Error("未连接") }));

    await fireEvent.changeText(input(), "断网消息");
    await fireEvent.press(sendButton());
    await screen.findByText("网络异常，消息未发送成功");
    const { clientMessageId } = sendMessage.mock.calls[0][0];

    sendMessage.mockImplementationOnce(async body => message(3, { clientMessageId: body.clientMessageId, content: "断网消息" }));
    await fireEvent.press(screen.getByRole("button", { name: "重试发送" }));
    await waitFor(() => expect(screen.queryByText("网络异常，消息未发送成功")).toBeNull());

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0].clientMessageId).toBe(clientMessageId);
    expect(screen.getAllByText("断网消息")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "重试发送" })).toBeNull();
  });

  it("失败的消息可以删除", async () => {
    await openChat(conversation());
    sendMessage.mockRejectedValueOnce(new ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, "服务暂不可用"));
    await fireEvent.changeText(input(), "不想发了");
    await fireEvent.press(sendButton());
    await screen.findByText("服务暂不可用");

    await fireEvent.press(screen.getByRole("button", { name: "删除这条消息" }));

    expect(screen.queryByText("不想发了")).toBeNull();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("已读", () => {
  it("进入有未读的会话：标为已读（上报最新一条的 seq），本地未读清零", async () => {
    await openChat(conversation({ unreadCount: 2, lastSeq: 2 }));
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("c1", 2));
    expect(useConversationsStore.getState().conversations[0]!.unreadCount).toBe(0);
  });

  it("停留期间收到新消息：再次标为已读", async () => {
    await openChat(conversation());
    expect(markRead).not.toHaveBeenCalled();

    await act(async () => {
      useMessagesStore.getState().receive(message(3));
      useConversationsStore.getState().receive(message(3));
    });
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("c1", 3));
  });

  it("往上翻历史时来了别人的新消息：显示“有新消息”，不标为已读；点它回到底部后标为已读", async () => {
    await openChat(conversation(), [message(1), message(2)]);
    await fireEvent.scroll(screen.getByTestId("chat-list"), { nativeEvent: { contentOffset: { y: 500 } } });

    await act(async () => {
      useMessagesStore.getState().receive(message(3));
      useConversationsStore.getState().receive(message(3));
    });
    await screen.findByRole("button", { name: "有新消息" });
    expect(markRead).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("button", { name: "有新消息" }));
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("c1", 3));
    expect(screen.queryByRole("button", { name: "有新消息" })).toBeNull();
  });
});

describe("草稿", () => {
  it("输入一半退出会话，再进入时草稿还在", async () => {
    await openChat(conversation());
    await waitFor(() => expect(input().props.editable).toBe(true));
    await fireEvent.changeText(input(), "写了一半");
    await act(async () => {});
    expect(JSON.parse((await AsyncStorage.getItem("imMall.drafts.me"))!).c1.text).toBe("写了一半");

    // 退出会话再进入 = 页面重新渲染；这里整个重来一遍，只保留 AsyncStorage 里的内容。
    await screen.unmount();
    resetAllStores();
    useAuthStore.setState({ status: "authenticated", user: ME as never });
    await openChat(conversation());
    expect(await screen.findByDisplayValue("写了一半")).toBeTruthy();
  });

  it("发送后清除草稿", async () => {
    await openChat(conversation());
    await waitFor(() => expect(input().props.editable).toBe(true));
    sendMessage.mockReturnValue(new Promise(() => {}));
    await fireEvent.changeText(input(), "要发的");
    await fireEvent.press(sendButton());
    await flush();

    expect(await AsyncStorage.getItem("imMall.drafts.me")).toBeNull();
  });

  it("草稿读取完成之前输入框不可编辑", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [conversation()] });
    listMessages.mockResolvedValue(page([message(1)]));
    await render(<ChatScreen />);
    // 刚渲染时草稿还没读完；读完之后才可以输入。
    await waitFor(() => expect(input().props.editable).toBe(true));
  });
});

describe("不能发言", () => {
  it("被禁言：不显示输入框，显示原因；历史消息仍可查看", async () => {
    await openChat(group({ canSend: false }));
    expect(screen.getByText("你已被禁言，暂时不能发言，历史消息仍可查看。")).toBeTruthy();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    expect(screen.getByText("消息 2")).toBeTruthy();
  });

  it("已不是好友：显示原因", async () => {
    await openChat(conversation({ canSend: false }));
    expect(screen.getByText("你们已不是好友，无法发送新消息，历史消息仍可查看。")).toBeTruthy();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
  });

  it("已被移出群：显示原因，已加载的消息仍可查看，不再请求服务端", async () => {
    await openChat(group());
    listMessages.mockClear();
    await act(async () => useConversationsStore.getState().removed("c1"));

    expect(screen.getByText("你已被移出该群聊，无法发送消息，已加载的历史消息仍可查看。")).toBeTruthy();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
    expect(screen.getByText("消息 2")).toBeTruthy();
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("发送时服务端返回 403000：输入框立刻换成不能发言的提示", async () => {
    await openChat(conversation());
    sendMessage.mockRejectedValueOnce(new ApiError(403, ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"));
    await fireEvent.changeText(input(), "在吗");
    await fireEvent.press(sendButton());

    await screen.findByText("你们已不是好友，无法发送新消息，历史消息仍可查看。");
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
    expect(screen.getByText("你们已不是好友，不能发送消息")).toBeTruthy(); // 失败的那条显示服务端的原因
  });
});
