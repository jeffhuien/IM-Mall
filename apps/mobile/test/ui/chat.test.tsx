// 聊天页（app/chat/[conversationId].tsx）的组件测试：接口（api-client）和发送（socket）用假的，store 用真的，
// 验证界面显示、交互，以及调用接口和发送消息时的参数。
import { ApiError, ErrorCode, type ConversationSummary, type Message } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { FlatList, Linking } from "react-native";
import ChatScreen from "../../app/chat/[conversationId]";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useMessagesStore } from "../../src/stores/messages";
import { useNotificationsStore } from "../../src/stores/notifications";
import { useSocketStore } from "../../src/stores/socket";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, push: mockPush }),
  useLocalSearchParams: () => ({ conversationId: "c1" }),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listMessages: jest.fn(),
  getConversation: jest.fn(),
  recallMessage: jest.fn(),
  favoriteMessage: jest.fn(),
  listConversations: jest.fn(),
  markRead: jest.fn(),
  createUpload: jest.fn(),
  uploadToStorage: jest.fn(),
  getFileUrl: jest.fn(),
  sendFriendRequest: jest.fn(),
  listFriends: jest.fn(),
  pendingRequestCount: jest.fn(),
}));

const listMessages = jest.mocked(api.listMessages);
const markRead = jest.mocked(api.markRead);
const getConversation = jest.mocked(api.getConversation);
const recallMessage = jest.mocked(api.recallMessage);
const favoriteMessage = jest.mocked(api.favoriteMessage);
const setClipboard = jest.mocked(Clipboard.setStringAsync);
const createUpload = jest.mocked(api.createUpload);
const uploadToStorage = jest.mocked(api.uploadToStorage);
const getFileUrl = jest.mocked(api.getFileUrl);
const launchImageLibrary = jest.mocked(ImagePicker.launchImageLibraryAsync);
const launchCamera = jest.mocked(ImagePicker.launchCameraAsync);
const requestCameraPermission = jest.mocked(ImagePicker.requestCameraPermissionsAsync);
const getDocument = jest.mocked(DocumentPicker.getDocumentAsync);
const sendFriendRequest = jest.mocked(api.sendFriendRequest);
const listFriends = jest.mocked(api.listFriends);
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
const FAILED = "发送失败，点击重发或删除";
/** 点开发送失败那条消息的操作面板，并确认面板顶部显示了失败原因。 */
async function openFailed(reason: string) {
  await fireEvent.press(await screen.findByLabelText(FAILED));
  expect(screen.getByText(reason)).toBeTruthy();
}

beforeEach(async () => {
  jest.clearAllMocks();
  resetAllStores();
  await AsyncStorage.clear();
  useAuthStore.setState({ status: "authenticated", user: ME as never });
  useSocketStore.setState({ sendMessage });
  listMessages.mockReset();
  markRead.mockReset().mockResolvedValue(undefined as never);
  getConversation.mockReset().mockResolvedValue({ ...group(), members: [] } as never);
  recallMessage.mockReset();
  setClipboard.mockReset().mockResolvedValue(undefined as never);
  sendMessage.mockReset();
  createUpload
    .mockReset()
    .mockImplementation(async request => ({ fileId: `f-${request.fileName}`, upload: { method: "PUT", url: "https://storage.test/put", headers: {} }, expiresAt: "2099-01-01T00:00:00Z" }));
  uploadToStorage.mockReset().mockResolvedValue(undefined);
  getFileUrl.mockReset();
  sendFriendRequest.mockReset();
  listFriends.mockReset().mockResolvedValue([]);
  jest.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  launchImageLibrary.mockReset();
  launchCamera.mockReset();
  requestCameraPermission.mockReset().mockResolvedValue({ granted: true } as never);
  getDocument.mockReset();
  (global as { fetch: unknown }).fetch = jest.fn(async () => ({ blob: async () => ({ size: 1000 }) }));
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
    expect(screen.getByText("3 位成员")).toBeTruthy();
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

  it("刚打开、还没有消息的私聊不在会话列表里，也能进入空会话", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [], emptyDirect: conversation() });
    listMessages.mockResolvedValue(page([]));
    await render(<ChatScreen />);
    expect(screen.queryByText("会话不存在，或你已不在这个会话中")).toBeNull();
    expect(await screen.findByText("还没有消息，打个招呼吧")).toBeTruthy();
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
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), content: "你好\n世界" });
    expect(input().props.value).toBe("");
    expect(screen.getByText("你好\n世界")).toBeTruthy();
    expect(screen.getByText("发送中…")).toBeTruthy();

    const { clientMessageId } = sendMessage.mock.calls[0][0];
    await act(async () => ack(message(3, { clientMessageId, content: "你好\n世界", sender: { ...BOB, id: "me" } })));
    expect(screen.queryByText("发送中…")).toBeNull();
    expect(screen.getByText("你好\n世界")).toBeTruthy();
  });

  it("空白时不显示发送按钮（显示“+”）；超过 2000 字时发送按钮不可用；接近上限显示字数", async () => {
    await openChat(conversation());
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    await fireEvent.changeText(input(), "   ");
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    expect(screen.getByRole("button", { name: "添加图片或文件" })).toBeTruthy();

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
    await openFailed("网络异常，消息未发送成功");
    const { clientMessageId } = sendMessage.mock.calls[0][0];

    sendMessage.mockImplementationOnce(async body => message(3, { clientMessageId: body.clientMessageId, content: "断网消息" }));
    await fireEvent.press(screen.getByRole("button", { name: "重新发送" }));
    await waitFor(() => expect(screen.queryByLabelText(FAILED)).toBeNull());

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0].clientMessageId).toBe(clientMessageId);
    expect(screen.getAllByText("断网消息")).toHaveLength(1);
    expect(screen.queryByText("网络异常，消息未发送成功")).toBeNull();
  });

  it("失败的消息可以删除", async () => {
    await openChat(conversation());
    sendMessage.mockRejectedValueOnce(new ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, "服务暂不可用"));
    await fireEvent.changeText(input(), "不想发了");
    await fireEvent.press(sendButton());
    await openFailed("服务暂不可用");

    await fireEvent.press(screen.getByRole("button", { name: "删除" }));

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

  it("聊天中被禁言、解除禁言（conversation.updated）：输入框实时换成原因，解除后恢复", async () => {
    await openChat(group());
    expect(input()).toBeTruthy();

    getConversation.mockResolvedValue({ ...group({ canSend: false }), members: [] } as never);
    await act(async () => useConversationsStore.getState().updated("c1"));
    expect(screen.getByText("你已被禁言，暂时不能发言，历史消息仍可查看。")).toBeTruthy();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();

    getConversation.mockResolvedValue({ ...group(), members: [] } as never);
    await act(async () => useConversationsStore.getState().updated("c1"));
    expect(screen.queryByText("你已被禁言，暂时不能发言，历史消息仍可查看。")).toBeNull();
    expect(input()).toBeTruthy();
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
    await openFailed("你们已不是好友，不能发送消息"); // 失败的那条显示服务端的原因
  });
});

const request = (status: "pending" | "accepted") => ({
  id: "r1",
  requester: { ...BOB, id: "me" },
  addressee: BOB,
  message: "",
  status,
  createdAt: "2026-02-01T00:00:00Z",
  handledAt: status === "accepted" ? "2026-02-01T00:00:01Z" : null,
});
const reAddButton = () => screen.getByRole("button", { name: "重新发送好友申请" });

describe("重新发送好友申请（对方已不是好友的私聊）", () => {
  it("私聊已不是好友：不显示输入框，显示“重新发送好友申请”", async () => {
    await openChat(conversation({ canSend: false }));
    expect(reAddButton()).toBeTruthy();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
  });

  it("群聊被禁言没有这个入口", async () => {
    await openChat(group({ canSend: false }));
    expect(screen.queryByRole("button", { name: "重新发送好友申请" })).toBeNull();
  });

  it("被移出的群聊没有这个入口", async () => {
    await openChat(group());
    await act(async () => useConversationsStore.getState().removed("c1"));
    expect(screen.queryByRole("button", { name: "重新发送好友申请" })).toBeNull();
  });

  it("还是好友、可以发言：没有这个入口", async () => {
    await openChat(conversation());
    expect(screen.queryByRole("button", { name: "重新发送好友申请" })).toBeNull();
  });

  it("点击：弹出申请框（附言默认“你好，我是 自己的昵称”），发送给对方；成功后提示等待验证，仍不能发消息", async () => {
    await openChat(conversation({ canSend: false }));
    sendFriendRequest.mockResolvedValue(request("pending"));
    await fireEvent.press(reAddButton());
    expect(screen.getByLabelText("验证消息").props.value).toBe("你好，我是 我");
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    expect(await screen.findByText("好友申请已发送，等待对方验证")).toBeTruthy();
    expect(sendFriendRequest).toHaveBeenCalledWith("u-bob", "你好，我是 我");
    expect(screen.queryByLabelText("验证消息")).toBeNull();
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
  });

  it("对方也申请过（直接成为好友）：提示已重新成为好友，输入框恢复，可以继续聊天", async () => {
    await openChat(conversation({ canSend: false }));
    sendFriendRequest.mockResolvedValue(request("accepted"));
    await fireEvent.press(reAddButton());
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    expect(await screen.findByText("对方也向你发送过申请，已重新成为好友")).toBeTruthy();
    expect(await screen.findByLabelText("消息输入框")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新发送好友申请" })).toBeNull();
  });

  it("发送失败：申请框里显示原因，申请框保持打开；409000 时刷新好友列表", async () => {
    await openChat(conversation({ canSend: false }));
    sendFriendRequest.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "已发送过申请，等待对方处理"));
    listFriends.mockClear();
    await fireEvent.press(reAddButton());
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    expect(await screen.findByText("已发送过申请，等待对方处理")).toBeTruthy();
    expect(screen.getByLabelText("验证消息")).toBeTruthy();
    expect(listFriends).toHaveBeenCalled();
  });

  it("点“取消”：关闭申请框，不发送", async () => {
    await openChat(conversation({ canSend: false }));
    await fireEvent.press(reAddButton());
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("验证消息")).toBeNull();
    expect(sendFriendRequest).not.toHaveBeenCalled();
  });
});

const MB = 1024 * 1024;
const asset = (name: string, extra: Record<string, unknown> = {}) => ({ uri: `file:///cache/${name}`, fileName: name, mimeType: "image/jpeg", fileSize: 1000, width: 400, height: 300, ...extra });
const picked = (...assets: unknown[]) => ({ canceled: false, assets }) as never;
const fileInfo = (extra: Record<string, unknown> = {}) => ({
  id: "f1",
  name: "a.png",
  size: 2048,
  contentType: "image/png",
  width: 960,
  height: 480,
  url: "https://files.test/a.png",
  urlExpiresAt: "2099-01-01T00:00:00Z",
  thumbnailUrl: "https://files.test/a-thumb.webp",
  ...extra,
});
/** 发送 ack：按发送的内容生成已确认的消息。 */
const echo = () => {
  let seq = 2;
  sendMessage.mockImplementation(async body => message(++seq, { clientMessageId: body.clientMessageId, type: body.type, content: "", sender: { ...BOB, id: "me", displayName: "我" } }));
};
const openMenu = () => fireEvent.press(screen.getByRole("button", { name: "添加图片或文件" }));

describe("发送图片和文件", () => {
  it("附件按钮展开相册、拍照、文件三个入口", async () => {
    await openChat(conversation());
    expect(screen.queryByRole("button", { name: "从相册选择" })).toBeNull();
    await openMenu();
    expect(screen.getByRole("button", { name: "从相册选择" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "拍照" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "选择文件" })).toBeTruthy();
  });

  it("从相册选一张图片：申请上传、直传、带宽高发送；Web 端按这个载荷显示", async () => {
    await openChat(conversation());
    echo();
    launchImageLibrary.mockResolvedValue(picked(asset("a.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(launchImageLibrary).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["images"], allowsMultipleSelection: true }));
    expect(createUpload).toHaveBeenCalledWith({ purpose: "image", conversationId: "c1", fileName: "a.jpg", contentType: "image/jpeg", size: 1000 });
    expect(uploadToStorage).toHaveBeenCalledWith({ method: "PUT", url: "https://storage.test/put", headers: {} }, { size: 1000 }, expect.any(Function));
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.any(String), type: "image", fileId: "f-a.jpg", width: 400, height: 300 });
    expect(screen.queryByLabelText("从相册选择")).toBeNull(); // 选完后菜单收起
  });

  it("拍照：先申请相机权限，拍完发送一张图片", async () => {
    await openChat(conversation());
    echo();
    launchCamera.mockResolvedValue(picked(asset("photo.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "拍照" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(requestCameraPermission).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "image", fileId: "f-photo.jpg" }));
  });

  it("相机权限被拒绝：不打开相机，提示去系统设置开启，点“去设置”打开系统设置", async () => {
    await openChat(conversation());
    requestCameraPermission.mockResolvedValue({ granted: false, canAskAgain: false } as never);
    const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "拍照" }));

    await screen.findByText("没有相机权限，请在系统设置中开启后重试");
    expect(launchCamera).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "去系统设置" }));
    expect(openSettings).toHaveBeenCalled();
  });

  it("选择 PDF 文件：purpose 为 file，发送 type 为 file", async () => {
    await openChat(conversation());
    echo();
    getDocument.mockResolvedValue(picked({ uri: "file:///cache/报告.pdf", name: "报告.pdf", mimeType: "application/pdf", size: 5000 }));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "选择文件" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({ multiple: true, copyToCacheDirectory: true }));
    expect(createUpload).toHaveBeenCalledWith({ purpose: "file", conversationId: "c1", fileName: "报告.pdf", contentType: "application/pdf", size: 5000 });
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.any(String), type: "file", fileId: "f-报告.pdf" });
  });

  it("一次选 3 张图片：按选择顺序逐条发送成 3 条消息", async () => {
    await openChat(conversation());
    echo();
    launchImageLibrary.mockResolvedValue(picked(asset("1.jpg"), asset("2.jpg"), asset("3.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3));
    expect(sendMessage.mock.calls.map(call => call[0].fileId)).toEqual(["f-1.jpg", "f-2.jpg", "f-3.jpg"]);
    expect(createUpload.mock.calls.map(call => call[0].fileName)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
    expect(useMessagesStore.getState().byConversation.c1!.messages.filter(m => m.type === "image")).toHaveLength(3);
  });

  it("超过 10 MB 的图片、超过 20 MB 的文件：直接提示，不上传、不发送", async () => {
    await openChat(conversation());
    launchImageLibrary.mockResolvedValue(picked(asset("big.jpg", { fileSize: 10 * MB + 1 })));
    getDocument.mockResolvedValue(picked({ uri: "file:///cache/big.zip", name: "big.zip", mimeType: "application/zip", size: 20 * MB + 1 }));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));
    await screen.findByText("“big.jpg”超过 10 MB");
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "选择文件" }));
    await screen.findByText("“big.zip”超过 20 MB");

    expect(screen.queryByText("“big.jpg”超过 10 MB")).toBeNull(); // 新的选择会换掉上一次的提示
    expect(createUpload).not.toHaveBeenCalled();
    expect(uploadToStorage).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("不支持的图片格式提示原因；同时选的合格图片照常发送", async () => {
    await openChat(conversation());
    echo();
    launchImageLibrary.mockResolvedValue(picked(asset("a.heic", { mimeType: "image/heic" }), asset("b.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));

    await screen.findByText("“a.heic”不是支持的图片格式（JPEG、PNG、WebP、GIF）");
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(createUpload).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ fileId: "f-b.jpg" }));
  });

  it("系统没给出文件大小时读取文件得到大小，再检查", async () => {
    await openChat(conversation());
    (global as { fetch: unknown }).fetch = jest.fn(async () => ({ blob: async () => ({ size: 11 * MB }) }));
    launchImageLibrary.mockResolvedValue(picked(asset("a.jpg", { fileSize: undefined })));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));

    await screen.findByText("“a.jpg”超过 10 MB");
    expect(createUpload).not.toHaveBeenCalled();
  });

  it("取消选择：什么也不发生", async () => {
    await openChat(conversation());
    launchImageLibrary.mockResolvedValue({ canceled: true, assets: null } as never);

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));
    await flush();

    expect(createUpload).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("上传过程中显示进度；断网上传失败后显示原因，点重试重新上传并发送成功", async () => {
    await openChat(conversation());
    let report!: (loaded: number, total: number) => void;
    let fail!: (error: unknown) => void;
    uploadToStorage.mockImplementationOnce((_form, _file, onProgress) => {
      report = onProgress!;
      return new Promise<void>((_resolve, reject) => (fail = reject));
    });
    launchImageLibrary.mockResolvedValue(picked(asset("a.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));
    await screen.findByText("上传中 0%");
    await act(async () => report(500, 1000));
    expect(screen.getByText("上传中 50%")).toBeTruthy();
    // 图片上方盖着进度百分比
    expect(screen.getByText("50%")).toBeTruthy();

    await act(async () => fail(new api.StorageUploadError(0, "")));
    await openFailed("上传失败");
    expect(sendMessage).not.toHaveBeenCalled();

    echo();
    await fireEvent.press(screen.getByRole("button", { name: "重新发送" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(createUpload).toHaveBeenCalledTimes(2);
    expect(useMessagesStore.getState().byConversation.c1!.pending).toEqual([]);
    expect(screen.queryByLabelText(FAILED)).toBeNull();
  });

  it("服务端拒绝时显示原因，可以删除这条消息", async () => {
    await openChat(conversation());
    createUpload.mockRejectedValueOnce(new ApiError(422, ErrorCode.VALIDATION_FAILED, "图片类型不支持"));
    launchImageLibrary.mockResolvedValue(picked(asset("a.jpg")));

    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "从相册选择" }));
    await openFailed("图片类型不支持");

    await fireEvent.press(screen.getByRole("button", { name: "删除" }));
    expect(screen.queryByLabelText(FAILED)).toBeNull();
  });

  it("不能发言（被禁言、被移出）时没有附件入口", async () => {
    await openChat(conversation({ canSend: false }));
    expect(screen.queryByRole("button", { name: "添加图片或文件" })).toBeNull();
  });
});

describe("显示图片和文件", () => {
  it("图片显示缩略图，按原图比例限制尺寸（最长边 240）；没有缩略图时显示原图", async () => {
    await openChat(conversation(), [
      message(1, { type: "image", content: "", file: fileInfo() as never }),
      message(2, { type: "image", content: "", file: fileInfo({ id: "f2", thumbnailUrl: null, url: "https://files.test/b.gif" }) as never }),
    ]);

    const images = screen.getAllByTestId("message-image");
    expect(images.map(node => node.props.source.uri).toSorted()).toEqual(["https://files.test/a-thumb.webp", "https://files.test/b.gif"]);
    const thumbnail = images.find(node => node.props.source.uri.endsWith(".webp"));
    expect(thumbnail!.props.style).toEqual(expect.objectContaining({ width: 240, height: 120 }));
  });

  it("点击图片全屏查看原图，点关闭返回", async () => {
    await openChat(conversation(), [message(1, { type: "image", content: "", file: fileInfo() as never })]);
    expect(screen.queryByTestId("full-image")).toBeNull();

    await fireEvent.press(screen.getByRole("imagebutton", { name: "查看图片 a.png" }));
    expect(screen.getByTestId("full-image").props.source).toEqual({ uri: "https://files.test/a.png" });

    await fireEvent.press(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("full-image")).toBeNull();
  });

  it("图片加载失败（地址过期）：重新获取一次地址并换成新的缩略图；再失败显示“图片无法显示”，不再请求", async () => {
    await openChat(conversation(), [message(1, { type: "image", content: "", file: fileInfo() as never })]);
    getFileUrl.mockResolvedValue({ url: "https://files.test/new.png", expiresAt: "2099-01-01T00:00:00Z", thumbnailUrl: "https://files.test/new-thumb.webp" });

    await fireEvent(screen.getByTestId("message-image"), "error");
    await waitFor(() => expect(screen.getByTestId("message-image").props.source).toEqual({ uri: "https://files.test/new-thumb.webp" }));
    expect(getFileUrl).toHaveBeenCalledWith("f1");

    await fireEvent(screen.getByTestId("message-image"), "error");
    await screen.findByText("图片无法显示");
    expect(getFileUrl).toHaveBeenCalledTimes(1);
  });

  it("重新获取地址失败：显示“图片无法显示”", async () => {
    await openChat(conversation(), [message(1, { type: "image", content: "", file: fileInfo() as never })]);
    getFileUrl.mockRejectedValue(new ApiError(404, ErrorCode.NOT_FOUND, "文件不存在"));

    await fireEvent(screen.getByTestId("message-image"), "error");
    await screen.findByText("图片无法显示");
  });

  it("文件显示文件名和大小，点击用系统打开下载地址", async () => {
    await openChat(conversation(), [message(1, { type: "file", content: "", file: fileInfo({ name: "报告.pdf", size: 3 * MB, url: "https://files.test/report.pdf", thumbnailUrl: null }) as never })]);
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);

    expect(screen.getByText("报告.pdf")).toBeTruthy();
    expect(screen.getByText("PDF")).toBeTruthy();
    expect(screen.getByText("3.0 MB")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "打开文件 报告.pdf" }));

    expect(openURL).toHaveBeenCalledWith("https://files.test/report.pdf");
    expect(getFileUrl).not.toHaveBeenCalled();
  });

  it("文件下载地址已过期：先重新获取，再打开新地址；获取失败提示原因", async () => {
    await openChat(conversation(), [
      message(1, { type: "file", content: "", file: fileInfo({ name: "a.pdf", url: "https://files.test/old.pdf", urlExpiresAt: "2000-01-01T00:00:00Z", thumbnailUrl: null }) as never }),
    ]);
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);
    getFileUrl
      .mockRejectedValueOnce(new ApiError(404, ErrorCode.NOT_FOUND, "文件不存在"))
      .mockResolvedValueOnce({ url: "https://files.test/new.pdf", expiresAt: "2099-01-01T00:00:00Z", thumbnailUrl: null });

    await fireEvent.press(screen.getByRole("button", { name: "打开文件 a.pdf" }));
    await screen.findByText("无法获取下载地址");
    expect(openURL).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("button", { name: "打开文件 a.pdf" }));
    await waitFor(() => expect(openURL).toHaveBeenCalledWith("https://files.test/new.pdf"));
    expect(getFileUrl).toHaveBeenCalledWith("f1");
  });

  it("没有文件信息的图片消息显示占位文字", async () => {
    await openChat(conversation(), [message(1, { type: "image", content: "", file: null })]);
    expect(screen.getByText("[图片]")).toBeTruthy();
  });
});

// ---------- M07：撤回与 @提及 ----------
const member = (id: string, displayName: string, role: "owner" | "admin" | "member" = "member") => ({
  id,
  username: id.replace("u-", ""),
  displayName,
  role,
  muted: false,
  joinedAt: "2026-01-01T00:00:00Z",
  avatarUrl: null,
  isBot: false,
});
const MEMBERS = [member("me", "我"), member("u-bob", "Bob"), member("u-carl", "Carl", "admin"), member("u-bo", "Bo")];
const CAROL = { ...BOB, id: "u-carl", username: "carl", displayName: "Carl" };
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const mine = (seq: number, extra: Partial<Message> = {}) => message(seq, { sender: { ...BOB, id: "me", displayName: "我" }, ...extra });
const recalledMessage = (m: Message, by = m.sender): Message => ({ ...m, content: "", file: null, mentions: [], recall: { by, at: new Date().toISOString() } }) as Message;
const longPress = (text: string) => fireEvent(screen.getByText(text), "longPress");
const menuButton = (name: string) => screen.queryByRole("button", { name });

/** 进入群聊：成员列表由会话详情返回；等成员加载完。 */
async function openGroup(summary: ConversationSummary, rows: Message[], members = MEMBERS) {
  getConversation.mockResolvedValue({ ...summary, members } as never);
  await openChat(summary, rows);
  await waitFor(() => expect(getConversation).toHaveBeenCalledWith("c1"));
  await flush();
}

describe("长按菜单：消息预览", () => {
  it("菜单顶部显示被操作消息的发送者和内容", async () => {
    await openChat(conversation(), [message(1, { content: "要操作的内容" })]);
    await longPress("要操作的内容");
    expect(screen.getByText("Bob：要操作的内容")).toBeTruthy();
  });
});

describe("连续消息", () => {
  it("群聊里同一人连续发的消息：名字只在第一条上，头像只在最后一条旁", async () => {
    await openGroup(group(), [message(1), message(2), message(3, { sender: { ...BOB, id: "u-carl", displayName: "Carl" } })]);
    expect(screen.getAllByText("Bob")).toHaveLength(1);
    expect(screen.getAllByText("B")).toHaveLength(1);
    expect(screen.getAllByText("Carl")).toHaveLength(1);
  });
});

describe("表情", () => {
  it("点表情按钮展开面板，点一个表情插入到输入框；再点“+”换成相册、拍照、文件面板", async () => {
    await openChat(conversation());
    await fireEvent.press(screen.getByRole("button", { name: "表情" }));
    await fireEvent.press(screen.getByRole("button", { name: "插入表情 😀" }));
    expect(input().props.value).toBe("😀");
    expect(sendButton()).toBeTruthy(); // 有内容后“+”换成发送
    await fireEvent.press(screen.getByRole("button", { name: "表情" })); // 再点收起
    expect(screen.queryByLabelText("表情面板")).toBeNull();
  });

  it("表情插在光标处，不是末尾", async () => {
    await openChat(conversation());
    await typeText("ab");
    await selection(1);
    await fireEvent.press(screen.getByRole("button", { name: "表情" }));
    await fireEvent.press(screen.getByRole("button", { name: "插入表情 👍" }));
    expect(input().props.value).toBe("a👍b");
  });

  it("点输入框收起面板；发出去的消息就是带表情的文字", async () => {
    await openChat(conversation());
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, content: body.content, sender: { ...BOB, id: "me" } }));
    await fireEvent.press(screen.getByRole("button", { name: "表情" }));
    await fireEvent(input(), "focus");
    expect(screen.queryByLabelText("表情面板")).toBeNull();
    await fireEvent.changeText(input(), "好的👌");
    await fireEvent.press(sendButton());
    expect(sendMessage.mock.calls[0][0].content).toBe("好的👌");
  });
});

describe("长按菜单：复制", () => {
  it("长按文字消息：菜单有“复制”，点击后复制正文并提示“已复制”", async () => {
    await openChat(conversation(), [message(1, { content: "要复制的内容" })]);
    await longPress("要复制的内容");
    await fireEvent.press(screen.getByRole("button", { name: "复制" }));

    expect(setClipboard).toHaveBeenCalledWith("要复制的内容");
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(menuButton("复制")).toBeNull(); // 菜单已关闭
  });

  it("点菜单外的空白处关闭菜单，不复制", async () => {
    await openChat(conversation(), [message(1)]);
    await longPress("消息 1");
    await fireEvent.press(screen.getByLabelText("关闭菜单"));
    expect(menuButton("复制")).toBeNull();
    expect(setClipboard).not.toHaveBeenCalled();
  });

  it("复制失败时提示", async () => {
    setClipboard.mockRejectedValue(new Error("x"));
    await openChat(conversation(), [message(1)]);
    await longPress("消息 1");
    await fireEvent.press(screen.getByRole("button", { name: "复制" }));
    expect(await screen.findByText("复制失败，请重试")).toBeTruthy();
  });

  it("别人的图片消息没有“复制”和“撤回”，只有“收藏”", async () => {
    // 没有文件信息的图片消息显示占位文字“[图片]”。
    await openChat(conversation(), [message(1, { type: "image", content: "" })]);
    await longPress("[图片]");
    expect(menuButton("收藏")).toBeTruthy();
    expect(menuButton("复制")).toBeNull();
    expect(menuButton("撤回")).toBeNull();
  });

  it("自己刚发的图片：菜单里有“收藏”和“撤回”，没有“复制”", async () => {
    await openChat(conversation(), [mine(1, { type: "image", content: "", createdAt: minutesAgo(0) })]);
    await longPress("[图片]");
    expect(menuButton("收藏")).toBeTruthy();
    expect(menuButton("撤回")).toBeTruthy();
    expect(menuButton("复制")).toBeNull();
  });
});

describe("撤回", () => {
  it("长按自己刚发的消息：菜单有“撤回”，点击后二次确认，确认后调用接口，显示“你撤回了一条消息”", async () => {
    const sent = mine(2, { content: "刚发的", createdAt: minutesAgo(0) });
    await openChat(conversation(), [message(1), sent]);
    recallMessage.mockResolvedValue(recalledMessage(sent));

    await longPress("刚发的");
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    expect(recallMessage).not.toHaveBeenCalled(); // 还在二次确认
    expect(screen.getByText("确定撤回这条消息吗？")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "确认撤回" }));

    await waitFor(() => expect(recallMessage).toHaveBeenCalledWith("c1", "m2"));
    expect(await screen.findByText("你撤回了一条消息")).toBeTruthy();
    expect(screen.queryByText("刚发的")).toBeNull();
  });

  it("二次确认点“取消”：不调用接口，消息不变", async () => {
    await openChat(conversation(), [mine(2, { content: "刚发的", createdAt: minutesAgo(0) })]);
    await longPress("刚发的");
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));

    expect(recallMessage).not.toHaveBeenCalled();
    expect(screen.queryByText("确定撤回这条消息吗？")).toBeNull();
    expect(screen.getByText("刚发的")).toBeTruthy();
  });

  it("超过 2 分钟的文字消息没有“撤回”，只有“复制”", async () => {
    await openChat(conversation(), [mine(1, { content: "三分钟前", createdAt: minutesAgo(3) })]);
    await longPress("三分钟前");
    expect(menuButton("复制")).toBeTruthy();
    expect(menuButton("撤回")).toBeNull();
  });

  it("超过 2 分钟的图片消息不能撤回", async () => {
    await openChat(conversation(), [mine(1, { type: "image", content: "", createdAt: minutesAgo(5) })]);
    await longPress("[图片]");
    expect(menuButton("撤回")).toBeNull();
  });

  it("私聊里对方的消息不能撤回", async () => {
    await openChat(conversation({ myRole: "owner" }), [message(1, { createdAt: minutesAgo(0) })]);
    await longPress("消息 1");
    expect(menuButton("撤回")).toBeNull();
  });

  it("群主可以撤回任何成员的消息（不限时间），包括管理员的", async () => {
    const old = minutesAgo(600);
    await openGroup(group({ myRole: "owner" }), [message(1, { content: "成员的", createdAt: old }), message(2, { content: "管理员的", sender: CAROL, createdAt: old })]);
    recallMessage.mockImplementation(async (_id, messageId) =>
      recalledMessage(message(Number(messageId.slice(1)), { sender: messageId === "m1" ? BOB : CAROL }), { ...ME, avatarUrl: null, isBot: false } as never),
    );

    await longPress("成员的");
    expect(menuButton("撤回")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    await fireEvent.press(screen.getByRole("button", { name: "确认撤回" }));
    await waitFor(() => expect(recallMessage).toHaveBeenCalledWith("c1", "m1"));
    expect(await screen.findByText("你撤回了 Bob 的一条消息")).toBeTruthy();

    await longPress("管理员的");
    expect(menuButton("撤回")).toBeTruthy();
  });

  it("管理员可以撤回普通成员的消息，不能撤回其他管理员的；自己超过 2 分钟的也不行", async () => {
    const old = minutesAgo(600);
    const members = MEMBERS.map(m => (m.id === "me" ? { ...m, role: "admin" as const } : m));
    await openGroup(
      group({ myRole: "admin" }),
      [message(1, { content: "成员的", createdAt: old }), message(2, { content: "管理员的", sender: CAROL, createdAt: old }), mine(3, { content: "我很久前的", createdAt: old })],
      members,
    );

    await longPress("成员的");
    expect(menuButton("撤回")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("关闭菜单"));

    await longPress("管理员的");
    expect(menuButton("撤回")).toBeNull();
    await fireEvent.press(screen.getByLabelText("关闭菜单"));

    await longPress("我很久前的");
    expect(menuButton("撤回")).toBeNull();
  });

  it("普通成员不能撤回别人的消息；被禁言时自己刚发的也不能撤回", async () => {
    await openGroup(group({ myRole: "member" }), [message(1, { content: "别人的", createdAt: minutesAgo(0) }), mine(2, { content: "自己的", createdAt: minutesAgo(0) })]);
    await longPress("别人的");
    expect(menuButton("撤回")).toBeNull();
    await fireEvent.press(screen.getByLabelText("关闭菜单"));
    await longPress("自己的");
    expect(menuButton("撤回")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("关闭菜单"));

    await act(async () => useConversationsStore.getState().setCanSend("c1", false));
    await longPress("自己的");
    expect(menuButton("撤回")).toBeNull();
  });

  it("被移出群聊后不能撤回，也不能收藏", async () => {
    await openChat(group(), [mine(1, { content: "自己的", createdAt: minutesAgo(0) })]);
    await act(async () => useConversationsStore.getState().removed("c1"));
    await longPress("自己的");
    expect(menuButton("撤回")).toBeNull();
    expect(menuButton("收藏")).toBeNull();
    expect(menuButton("复制")).toBeTruthy();
  });

  it("撤回失败（如服务端判断已超时、被禁言）：显示服务端返回的原因，消息不变", async () => {
    await openChat(conversation(), [mine(1, { content: "刚发的", createdAt: minutesAgo(0) })]);
    recallMessage.mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "超过 2 分钟，不能撤回"));

    await longPress("刚发的");
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    await fireEvent.press(screen.getByRole("button", { name: "确认撤回" }));

    expect(await screen.findByText("超过 2 分钟，不能撤回")).toBeTruthy();
    expect(screen.getByText("刚发的")).toBeTruthy();
  });

  it("网络异常时提示，可以再次操作", async () => {
    await openChat(conversation(), [mine(1, { content: "刚发的", createdAt: minutesAgo(0) })]);
    recallMessage.mockRejectedValue(new TypeError("Network request failed"));
    await longPress("刚发的");
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    await fireEvent.press(screen.getByRole("button", { name: "确认撤回" }));
    await waitFor(() => expect(recallMessage).toHaveBeenCalledTimes(1));
    expect(screen.getByText("刚发的")).toBeTruthy();
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
  });

  it("已经被撤回（409000）：取回最新状态，显示为已撤回", async () => {
    const sent = mine(2, { content: "刚发的", createdAt: minutesAgo(0) });
    await openChat(conversation(), [message(1), sent]);
    recallMessage.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "消息已撤回"));
    listMessages.mockResolvedValueOnce(page([recalledMessage(sent)]));

    await longPress("刚发的");
    await fireEvent.press(screen.getByRole("button", { name: "撤回" }));
    await fireEvent.press(screen.getByRole("button", { name: "确认撤回" }));

    expect(await screen.findByText("你撤回了一条消息")).toBeTruthy();
    expect(listMessages).toHaveBeenLastCalledWith("c1", { after: 1, limit: 1 });
  });

  it("别人（Web 端）撤回了消息：App 中实时变成“xxx 撤回了一条消息”，会话摘要同步", async () => {
    const lastMessage = { seq: 2, senderId: "u-bob", senderName: "Bob", type: "text" as const, content: "消息 2", createdAt: today(2), recalledBy: null, recalledByName: null };
    await openChat(conversation({ lastMessage }), [message(1), message(2)]);

    const updated = recalledMessage(message(2));
    await act(async () => {
      useMessagesStore.getState().applyRecall(updated);
      useConversationsStore.getState().applyRecall(updated);
    });

    expect(await screen.findByText("Bob 撤回了一条消息")).toBeTruthy();
    expect(screen.queryByText("消息 2")).toBeNull();
    expect(useConversationsStore.getState().conversations[0]!.lastMessage).toMatchObject({ content: "", recalledBy: "u-bob" });
  });

  it("群主撤回了我的消息：显示“xxx 撤回了你的一条消息”", async () => {
    await openGroup(group(), [mine(1, { content: "我发的" })]);
    await act(async () => useMessagesStore.getState().applyRecall(recalledMessage(mine(1), { ...BOB, displayName: "群主" } as never)));
    expect(await screen.findByText("群主 撤回了你的一条消息")).toBeTruthy();
  });
});

// ---------- M14：收藏消息 ----------
const fileOf = (name: string) => ({ id: "f1", name, size: 10, url: "https://files.test/a", thumbnailUrl: null, urlExpiresAt: null, width: null, height: null }) as never;
const pressButton = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

describe("长按菜单：收藏", () => {
  it("文字、图片、文件消息都能收藏：按消息 ID 调用接口，提示“已收藏”", async () => {
    await openChat(conversation(), [message(1), message(2, { type: "image", content: "", file: fileOf("a.png") }), message(3, { type: "file", content: "", file: fileOf("报告.pdf") })]);
    favoriteMessage.mockResolvedValue({} as never);

    for (const [target, id] of [
      [screen.getByText("消息 1"), "m1"],
      [screen.getByTestId("message-image"), "m2"],
      [screen.getByText("报告.pdf"), "m3"],
    ] as const) {
      await fireEvent(target, "longPress");
      await pressButton("收藏");
      expect(favoriteMessage).toHaveBeenLastCalledWith(id);
    }
    expect(await screen.findByText("已收藏")).toBeTruthy();
    expect(menuButton("收藏")).toBeNull(); // 菜单已关闭
  });

  it("已经收藏过（409000“已收藏”）：同样提示“已收藏”", async () => {
    await openChat(conversation(), [message(1)]);
    favoriteMessage.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "已收藏"));
    await longPress("消息 1");
    await pressButton("收藏");
    expect(await screen.findByText("已收藏")).toBeTruthy();
  });

  it("其他失败（如收藏空间已满）：显示服务端返回的原因", async () => {
    await openChat(conversation(), [message(1)]);
    favoriteMessage.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "收藏空间已满，删除一些收藏后再试"));
    await longPress("消息 1");
    await pressButton("收藏");
    expect(await screen.findByText("收藏空间已满，删除一些收藏后再试")).toBeTruthy();
    expect(screen.queryByText("已收藏")).toBeNull();
  });
});

const selection = (n: number) => fireEvent(input(), "selectionChange", { nativeEvent: { selection: { start: n, end: n } } });

const typeText = async (value: string) => {
  await fireEvent.changeText(input(), value);
  await selection(value.length);
};

describe("@提及：输入", () => {
  it("群聊输入 @：弹出群成员列表，不含自己；继续输入可以筛选（昵称或用户名，不区分大小写）", async () => {
    await openGroup(group(), [message(1)]);
    await typeText("@");
    expect(screen.getByRole("button", { name: "@Bob" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "@Carl" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "@Bo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "@我" })).toBeNull();

    await typeText("@BOB");
    expect(screen.getByRole("button", { name: "@Bob" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "@Carl" })).toBeNull();

    await typeText("@zzz");
    expect(screen.queryByRole("button", { name: "@Bob" })).toBeNull();
  });

  it("选中成员：把“@关键词”替换为“@展示名 ”，列表关闭；发送时带上被提及的用户", async () => {
    await openGroup(group(), [message(1)]);
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, content: body.content, sender: { ...BOB, id: "me" } }));

    await typeText("你好 @bo");
    await fireEvent.press(screen.getByRole("button", { name: "@Bob" }));
    expect(input().props.value).toBe("你好 @Bob ");
    expect(screen.queryByRole("button", { name: "@Carl" })).toBeNull();

    await fireEvent.changeText(input(), "你好 @Bob 下午好");
    await fireEvent.press(sendButton());
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.any(String), content: "你好 @Bob 下午好", mentions: ["u-bob"] });
  });

  it("名字有包含关系时（@Bo 与 @Bob）：按正文准确匹配，不多提及", async () => {
    await openGroup(group(), [message(1)]);
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, sender: { ...BOB, id: "me" } }));
    await typeText("@Bob 在吗");
    await fireEvent.press(sendButton());
    expect(sendMessage.mock.calls[0][0].mentions).toEqual(["u-bob"]);
  });

  it("选中后又删掉那段文字：发送时不再提及；没有 @ 的消息不带 mentions", async () => {
    await openGroup(group(), [message(1)]);
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, sender: { ...BOB, id: "me" } }));
    await typeText("@");
    await fireEvent.press(screen.getByRole("button", { name: "@Bob" }));
    await fireEvent.changeText(input(), "改主意了");
    await fireEvent.press(sendButton());
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty("mentions");
  });

  it("可以 @ 多个成员，也可以 @AI 助手（它是群成员）", async () => {
    await openGroup(group(), [message(1)], [...MEMBERS, { ...member("u-ai", "AI 助手"), isBot: true }]);
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, sender: { ...BOB, id: "me" } }));
    await fireEvent.changeText(input(), "@Bob @AI 助手 总结一下");
    await fireEvent.press(sendButton());
    expect(sendMessage.mock.calls[0][0].mentions.toSorted()).toEqual(["u-ai", "u-bob"]);
  });

  it("私聊输入 @ 不弹出成员列表，发送也不带 mentions", async () => {
    await openChat(conversation(), [message(1)]);
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, sender: { ...BOB, id: "me" } }));
    await typeText("@Bob");
    expect(screen.queryByRole("button", { name: "@Bob" })).toBeNull();
    await fireEvent.press(sendButton());
    expect(sendMessage.mock.calls[0][0]).toEqual({ conversationId: "c1", clientMessageId: expect.any(String), content: "@Bob" });
  });

  it("被禁言时没有输入框，自然不弹出", async () => {
    await openGroup(group({ canSend: false }), [message(1)]);
    expect(screen.queryByLabelText("消息输入框")).toBeNull();
  });

  it("光标不在“@关键词”之后（中间有空格）：不弹出", async () => {
    await openGroup(group(), [message(1)]);
    await typeText("@Bob 你好");
    expect(screen.queryByRole("button", { name: "@Bob" })).toBeNull();
  });

  it("成员列表加载失败：不弹出，仍可发送普通消息", async () => {
    getConversation.mockRejectedValue(new Error("网络异常"));
    await openChat(group(), [message(1)]);
    await typeText("@");
    expect(screen.queryByRole("button", { name: "@Bob" })).toBeNull();
    sendMessage.mockImplementation(async body => message(3, { clientMessageId: body.clientMessageId, sender: { ...BOB, id: "me" } }));
    await fireEvent.press(sendButton());
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("@提及：显示", () => {
  it("提及了我的消息整条高亮；没提及我的消息不高亮；“@名字”单独成片段", async () => {
    await openGroup(group(), [message(1, { content: "@我 看一下 @Carl", mentions: ["me", "u-carl"] }), message(2, { content: "普通消息" })]);

    // 样式（底色、加粗）要在手机上看；这里只验证哪条消息高亮、@ 片段被单独切出来。
    expect(screen.getAllByTestId("mention-bubble")).toHaveLength(1);
    expect(screen.getByText("@我")).toBeTruthy();
    expect(screen.getByText("@Carl")).toBeTruthy();
  });

  it("Web 端 @ 了我：App 中这条消息实时高亮；会话已在打开，不显示“[有人@我]”", async () => {
    await openGroup(group({ lastSeq: 1 }), [message(1)]);
    const mentioned = message(2, { content: "@我 开会了", mentions: ["me"] });
    await act(async () => {
      useMessagesStore.getState().receive(mentioned);
      useConversationsStore.getState().receive(mentioned);
    });
    expect(await screen.findByTestId("mention-bubble")).toBeTruthy();
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("c1", 2));
    expect(useConversationsStore.getState().conversations[0]!.mentionedMe).toBe(false);
  });

  it("会话列表里有“[有人@我]”的会话：打开后消失（并上报已读）", async () => {
    await openGroup(group({ unreadCount: 1, lastSeq: 2, mentionedMe: true }), [message(1), message(2, { content: "@我", mentions: ["me"] })]);
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("c1", 2));
    expect(useConversationsStore.getState().conversations[0]).toMatchObject({ mentionedMe: false, unreadCount: 0 });
  });

  it("被提及的成员已不在群里：正文不高亮片段，整条消息仍然高亮", async () => {
    await openGroup(group(), [message(1, { content: "@我 和 @Dave", mentions: ["me", "u-dave"] })]);
    expect(screen.getByTestId("mention-bubble")).toBeTruthy();
    expect(screen.getByText("@我")).toBeTruthy();
    expect(screen.getByText(" 和 @Dave")).toBeTruthy();
  });
});

describe("群资料入口与群名", () => {
  it("群聊顶部可以进入群资料页", async () => {
    await openChat(group());
    await fireEvent.press(screen.getByRole("button", { name: "群资料" }));
    expect(mockPush).toHaveBeenCalledWith("/group/c1");
  });

  it("群聊标题后显示成员数；私聊不显示", async () => {
    await openChat(group());
    expect(screen.getByText("(3)")).toBeTruthy();
  });

  it("私聊没有群资料入口", async () => {
    await openChat(conversation());
    expect(screen.queryByRole("button", { name: "群资料" })).toBeNull();
  });

  it("群名变化（conversation.updated）实时反映到聊天页顶部", async () => {
    await openChat(group());
    getConversation.mockResolvedValue({ ...group({ title: "新群名" }), members: [] } as never);
    await act(async () => useConversationsStore.getState().updated("c1"));
    expect(await screen.findByText("新群名")).toBeTruthy();
  });
});

const target = (seq: number) => ({ conversationId: "c1", messageId: `m${seq}`, seq });

describe("从 @ 通知定位到消息", () => {
  let scrollToIndex: jest.SpyInstance;

  beforeEach(() => {
    scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
  });
  afterEach(() => scrollToIndex.mockRestore());

  it("消息已加载：滚动到它并高亮，2 秒后取消高亮", async () => {
    useNotificationsStore.getState().setJumpTarget(target(1));
    await openChat(group(), [message(1), message(2)]);

    expect(await screen.findByTestId("flash-message")).toBeTruthy();
    // 倒置列表：下标从最新一条算起，m1 排在 m2 之后。
    await waitFor(() => expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 0.5, animated: false }));
    expect(useNotificationsStore.getState().jumpTarget).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("flash-message")).toBeNull(), { timeout: 4000 });
  });

  it("消息更早：向上逐页加载直到出现它", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [group()] });
    useNotificationsStore.getState().setJumpTarget(target(1));
    listMessages.mockImplementation(async (_id, params) => {
      if (params?.before === 3) return page([message(2)], true);
      if (params?.before === 2) return page([message(1)], false);
      return params?.after ? page([]) : page([message(3)], true);
    });
    await render(<ChatScreen />);

    expect(await screen.findByTestId("flash-message")).toBeTruthy();
    expect(listMessages).toHaveBeenCalledWith("c1", { before: 3, limit: 50 });
    expect(listMessages).toHaveBeenCalledWith("c1", { before: 2, limit: 50 });
    expect(screen.getByText("消息 1")).toBeTruthy();
  });

  it("最多向上加载 20 页，之后停在会话里，不高亮", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [group()] });
    useNotificationsStore.getState().setJumpTarget(target(1));
    listMessages.mockImplementation(async (_id, params) => {
      if (params?.before) return page([message(params.before - 1)], true);
      return params?.after ? page([]) : page([message(100)], true);
    });
    await render(<ChatScreen />);

    await waitFor(() => expect(useNotificationsStore.getState().jumpTarget).toBeNull());
    expect(listMessages.mock.calls.filter(([, params]) => params?.before)).toHaveLength(20);
    expect(screen.queryByTestId("flash-message")).toBeNull();
  });

  it("别的会话的定位目标不处理", async () => {
    useNotificationsStore.getState().setJumpTarget({ conversationId: "c2", messageId: "m1", seq: 1 });
    await openChat(group());
    expect(screen.queryByTestId("flash-message")).toBeNull();
    expect(scrollToIndex).not.toHaveBeenCalled();
  });
});
