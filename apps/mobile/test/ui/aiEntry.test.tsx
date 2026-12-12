// “消息”标签顶部的 AI 助手固定入口（对照 Web 端 openAiChat）。
import { ApiError, ErrorCode, type ConversationDetail, type ConversationSummary } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import MessagesTab from "../../app/(tabs)/index";
import { resetAllStores } from "../../src/platform";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), listConversations: jest.fn(), createDirect: jest.fn() }));

const listConversations = jest.mocked(api.listConversations);
const createDirect = jest.mocked(api.createDirect);

const BOT = { id: "bot-1", username: "ai_assistant", displayName: "AI 助手", avatarUrl: null, isBot: true };
const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
const summary = (id: string, peer: typeof BOT | typeof BOB): ConversationSummary => ({
  id,
  type: "direct",
  title: null,
  peer,
  memberCount: 2,
  lastSeq: 1,
  lastMessage: { seq: 1, senderId: peer.id, senderName: peer.displayName, type: "text", content: "你好", createdAt: "2026-02-01T00:00:00Z", recalledBy: null, recalledByName: null },
  lastMessageAt: "2026-02-01T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
});
const detail = (lastSeq: number) => ({ ...summary("d-ai", BOT), lastSeq, creatorId: "me", members: [] }) as unknown as ConversationDetail;
const enableAi = () => act(async () => useAiStore.getState().applyFeatures({ notifications: true, aiAssistant: { userId: "bot-1" } }));

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listConversations.mockReset().mockResolvedValue([]);
  createDirect.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
});

describe("AI 助手入口", () => {
  it("AI 助手启用且还没有私聊、也没有会话：空状态里有“和 AI 助手聊聊”，点击创建私聊并进入", async () => {
    await render(<MessagesTab />);
    await screen.findByText("还没有会话");
    await enableAi();
    createDirect.mockResolvedValue(detail(0));

    await fireEvent.press(screen.getByRole("button", { name: "和 AI 助手聊聊" }));

    await act(async () => {});
    expect(createDirect).toHaveBeenCalledWith("bot-1");
    expect(mockPush).toHaveBeenCalledWith("/chat/d-ai");
  });

  it("入口排在会话列表的最上面", async () => {
    listConversations.mockResolvedValue([summary("d-bob", BOB)]);
    await render(<MessagesTab />);
    await screen.findByLabelText("Bob，0 条未读");
    await enableAi();
    const labels = screen.getAllByRole("button").map(node => node.props.accessibilityLabel);
    expect(labels.indexOf("AI 助手")).toBeLessThan(labels.indexOf("Bob，0 条未读"));
  });

  it("有会话时入口是列表顶部的固定一行，点击创建私聊并进入", async () => {
    listConversations.mockResolvedValue([summary("d-bob", BOB)]);
    await render(<MessagesTab />);
    await screen.findByLabelText("Bob，0 条未读");
    await enableAi();
    createDirect.mockResolvedValue(detail(0));
    await fireEvent.press(screen.getByRole("button", { name: "AI 助手" }));
    await act(async () => {});
    expect(createDirect).toHaveBeenCalledWith("bot-1");
    expect(mockPush).toHaveBeenCalledWith("/chat/d-ai");
  });

  it("AI 助手未启用时不显示入口", async () => {
    listConversations.mockResolvedValue([summary("d-bob", BOB)]);
    await render(<MessagesTab />);
    await screen.findByLabelText("Bob，0 条未读");
    expect(screen.queryByRole("button", { name: "AI 助手" })).toBeNull();
  });

  it("已有与 AI 助手的私聊：不再显示入口，它作为普通会话出现在列表里", async () => {
    listConversations.mockResolvedValue([summary("d-ai", BOT)]);
    await render(<MessagesTab />);
    await enableAi();
    expect(await screen.findByLabelText("AI 助手，0 条未读")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^AI 助手/ })).toHaveLength(1);
  });

  it("创建私聊失败：显示原因，不跳转，可以再点", async () => {
    await render(<MessagesTab />);
    await screen.findByText("还没有会话");
    await enableAi();
    createDirect.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了"));
    await fireEvent.press(screen.getByRole("button", { name: "和 AI 助手聊聊" }));
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();

    createDirect.mockResolvedValueOnce(detail(0));
    await fireEvent.press(screen.getByRole("button", { name: "和 AI 助手聊聊" }));
    await act(async () => {});
    expect(mockPush).toHaveBeenCalledWith("/chat/d-ai");
  });

  it("创建中重复点击只请求一次", async () => {
    await render(<MessagesTab />);
    await screen.findByText("还没有会话");
    await enableAi();
    let done!: (value: ConversationDetail) => void;
    createDirect.mockReturnValue(new Promise(resolve => (done = resolve)));
    await fireEvent.press(screen.getByRole("button", { name: "和 AI 助手聊聊" }));
    await fireEvent.press(screen.getByRole("button", { name: "和 AI 助手聊聊" }));
    expect(createDirect).toHaveBeenCalledTimes(1);
    await act(async () => done(detail(0)));
    expect(mockPush).toHaveBeenCalledTimes(1);
  });
});
