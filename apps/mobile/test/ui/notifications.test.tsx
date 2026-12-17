// 通知中心页和“我的”标签的入口：接口用假的，store 用真的，验证显示、交互和调用参数。
import { ApiError, type ConversationSummary, ErrorCode, type Notification } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import MeTab from "../../app/(tabs)/me";
import NotificationsScreen from "../../app/notifications";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useNotificationsStore } from "../../src/stores/notifications";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack, push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listNotifications: jest.fn(),
  markNotificationRead: jest.fn(),
  markAllNotificationsRead: jest.fn(),
}));

const listNotifications = jest.mocked(api.listNotifications);
const markNotificationRead = jest.mocked(api.markNotificationRead);
const markAllNotificationsRead = jest.mocked(api.markAllNotificationsRead);

const notification = (id: string, extra: Partial<Notification> = {}): Notification => ({
  id,
  type: "group_invited",
  conversation: { id: "g1", title: "周末爬山" },
  actor: { id: "u1", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false },
  message: null,
  createdAt: "2026-01-01T00:00:00Z",
  readAt: null,
  ...extra,
});
const mention = notification("n-at", { type: "mention", message: { id: "m7", seq: 7, preview: "@我 几点出发？", recalled: false } });
const page = (rows: Notification[], nextCursor: string | null = null) => ({ rows, nextCursor, hasMore: nextCursor !== null });
const INVITED = "Alice 邀请你加入了「周末爬山」";
const MENTION = "Alice 在「周末爬山」中 @了你";
const PREVIEW = "@我 几点出发？";

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  useAuthStore.setState({ status: "authenticated", user: { id: "me", username: "me", displayName: "我", email: null, avatarUrl: null } as never });
  useConversationsStore.setState({ status: "ready", conversations: [{ id: "g1", type: "group" } as ConversationSummary] });
  useNotificationsStore.setState({ enabled: true });
  listNotifications.mockReset().mockResolvedValue(page([]));
  markNotificationRead.mockReset().mockResolvedValue({ unreadCount: 0 });
  markAllNotificationsRead.mockReset().mockResolvedValue({ unreadCount: 0 });
});

describe("“我的”标签的通知入口", () => {
  it("显示未读数并实时更新，点击进入通知中心", async () => {
    await render(<MeTab />);
    expect(screen.getByRole("button", { name: "通知" })).toBeTruthy();

    await act(async () => useNotificationsStore.getState().received(mention, 1));
    expect(screen.getByText("1")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "通知，1 条未读" }));
    expect(mockPush).toHaveBeenCalledWith("/notifications");

    await act(async () => useNotificationsStore.setState({ unreadCount: 100 }));
    expect(screen.getByText("99+")).toBeTruthy();
  });

  it("通知未启用时不显示入口", async () => {
    useNotificationsStore.setState({ enabled: false });
    await render(<MeTab />);
    expect(screen.queryByText("通知")).toBeNull();
  });
});

describe("通知中心页", () => {
  it("加载第一页，显示文字和未读标记", async () => {
    listNotifications.mockResolvedValue(page([mention, notification("n-read", { readAt: "2026-01-02T00:00:00Z" })]));
    await render(<NotificationsScreen />);
    expect(await screen.findByText(MENTION)).toBeTruthy();
    expect(screen.getByText(INVITED)).toBeTruthy();
    expect(listNotifications).toHaveBeenCalledWith({ limit: 20 });
    expect(screen.getByText(PREVIEW)).toBeTruthy();
    expect(screen.getAllByTestId("unread-dot")).toHaveLength(1);
    expect(screen.getByText("没有更多通知了")).toBeTruthy();
  });

  it("被邀请、移出、设为管理员、禁言各显示对应的文字", async () => {
    listNotifications.mockResolvedValue(
      page([notification("1"), notification("2", { type: "group_removed" }), notification("3", { type: "group_admin_set" }), notification("4", { type: "group_muted" })]),
    );
    await render(<NotificationsScreen />);
    expect(await screen.findByText(INVITED)).toBeTruthy();
    expect(screen.getByText("Alice 将你移出了「周末爬山」")).toBeTruthy();
    expect(screen.getByText("Alice 将你设为了「周末爬山」的管理员")).toBeTruthy();
    expect(screen.getByText("Alice 在「周末爬山」中将你禁言")).toBeTruthy();
  });

  it("标题显示未读数", async () => {
    useNotificationsStore.setState({ unreadCount: 3 });
    listNotifications.mockResolvedValue(page([mention]));
    await render(<NotificationsScreen />);
    expect(await screen.findByText("通知 (3)")).toBeTruthy();
  });

  it("没有通知时显示空状态", async () => {
    await render(<NotificationsScreen />);
    expect(await screen.findByText("暂无通知")).toBeTruthy();
    expect(screen.getByText(/群里有人 @你/)).toBeTruthy();
  });

  it("加载失败显示原因，点“重试”再次请求", async () => {
    listNotifications.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了", null, ""));
    await render(<NotificationsScreen />);
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    listNotifications.mockResolvedValue(page([mention]));
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(MENTION)).toBeTruthy();
  });

  it("滑到底部或点“加载更多”按游标加载下一页；失败时保留已有的并显示原因", async () => {
    listNotifications
      .mockResolvedValueOnce(page([mention], "n-at"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([notification("older")]));
    await render(<NotificationsScreen />);
    await screen.findByText(MENTION);

    await fireEvent(screen.getByTestId("notification-list"), "endReached");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(screen.getByText(MENTION)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(INVITED)).toBeTruthy();
    expect(listNotifications).toHaveBeenLastCalledWith({ cursor: "n-at", limit: 20 });
    expect(screen.queryByText("无法连接服务器，请稍后重试")).toBeNull();
  });

  it("新通知实时出现在顶部；别处标为已读后未读标记消失", async () => {
    listNotifications.mockResolvedValue(page([notification("n-old")]));
    await render(<NotificationsScreen />);
    await screen.findByText(INVITED);

    await act(async () => useNotificationsStore.getState().received(mention, 2));
    expect(screen.getByText(MENTION)).toBeTruthy();
    expect(screen.getAllByTestId("unread-dot")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^未读，/ })[0]?.props.accessibilityLabel).toBe(`未读，${MENTION}：${PREVIEW}`);

    await act(async () => useNotificationsStore.getState().readElsewhere(["n-at"], 1));
    expect(screen.getAllByTestId("unread-dot")).toHaveLength(1);
    expect(useNotificationsStore.getState().unreadCount).toBe(1);
  });

  it("点 @ 通知：标为已读，进入群聊，记下要定位的消息", async () => {
    useNotificationsStore.setState({ unreadCount: 1 });
    listNotifications.mockResolvedValue(page([mention]));
    await render(<NotificationsScreen />);
    await fireEvent.press(await screen.findByText(MENTION));

    expect(markNotificationRead).toHaveBeenCalledWith("n-at");
    expect(mockPush).toHaveBeenCalledWith("/chat/g1");
    expect(useNotificationsStore.getState().jumpTarget).toEqual({ conversationId: "g1", messageId: "m7", seq: 7 });
    await waitFor(() => expect(screen.queryByTestId("unread-dot")).toBeNull());
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
  });

  it("点其他通知、消息已撤回的 @ 通知：只进入群聊，不定位", async () => {
    const recalled = notification("n-recalled", { type: "mention", message: { id: "m8", seq: 8, preview: "", recalled: true } });
    listNotifications.mockResolvedValue(page([notification("n-invite"), recalled]));
    await render(<NotificationsScreen />);
    await fireEvent.press(await screen.findByText(INVITED));
    await fireEvent.press(screen.getByText("Alice 在「周末爬山」中 @了你（消息已撤回）"));
    expect(mockPush.mock.calls).toEqual([["/chat/g1"], ["/chat/g1"]]);
    expect(useNotificationsStore.getState().jumpTarget).toBeNull();
  });

  it("会话已不在列表中：标为已读，提示“你已不在这个群聊中”，不跳转", async () => {
    useConversationsStore.setState({ conversations: [] });
    listNotifications.mockResolvedValue(page([mention]));
    await render(<NotificationsScreen />);
    await fireEvent.press(await screen.findByText(MENTION));
    expect(screen.getByText("你已不在这个群聊中")).toBeTruthy();
    expect(markNotificationRead).toHaveBeenCalledWith("n-at");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("“全部已读”：调用接口，未读数为 0，之后按钮不可点", async () => {
    useNotificationsStore.setState({ unreadCount: 2 });
    listNotifications.mockResolvedValue(page([mention, notification("n2")]));
    await render(<NotificationsScreen />);
    await screen.findByText(MENTION);
    await fireEvent.press(screen.getByRole("button", { name: "全部已读" }));

    expect(markAllNotificationsRead).toHaveBeenCalledTimes(1);
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
    expect(screen.getByText("已全部标为已读")).toBeTruthy();
    expect(screen.queryByTestId("unread-dot")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "全部已读" }));
    expect(markAllNotificationsRead).toHaveBeenCalledTimes(1);
  });

  it("点返回回到上一页", async () => {
    await render(<NotificationsScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "返回" }));
    expect(mockBack).toHaveBeenCalled();
  });
});
