// 好友资料页：资料显示、发消息（进入私聊，没有会话时创建）、删除好友（二次确认、409000 处理）。
import type { ConversationDetail, ConversationSummary, Friend } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import FriendProfileScreen from "../../app/friend/[userId]";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: mockBack }), useLocalSearchParams: () => ({ userId: "u1" }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), listFriends: jest.fn(), pendingRequestCount: jest.fn(), removeFriend: jest.fn(), createDirect: jest.fn() }));

const listFriends = jest.mocked(api.listFriends);
const removeFriend = jest.mocked(api.removeFriend);
const createDirect = jest.mocked(api.createDirect);

const ALICE: Friend = { id: "u1", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false, friendSince: "2026-03-05T08:00:00Z", online: true };
const directSummary = (id: string, lastSeq: number): ConversationSummary =>
  ({
    id,
    type: "direct",
    title: null,
    peer: ALICE,
    memberCount: 2,
    lastSeq,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
  }) as ConversationSummary;
const detail = (id: string, lastSeq: number) => ({ ...directSummary(id, lastSeq), creatorId: "me", members: [] }) as unknown as ConversationDetail;

beforeEach(async () => {
  jest.clearAllMocks();
  resetAllStores();
  listFriends.mockReset().mockResolvedValue([ALICE]);
  jest.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  removeFriend.mockReset();
  createDirect.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
  await useFriendsStore.getState().refresh();
});

describe("资料", () => {
  it("显示展示名、用户名、在线状态、成为好友的时间", async () => {
    await render(<FriendProfileScreen />);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("用户名：alice")).toBeTruthy();
    expect(screen.getByText("在线")).toBeTruthy();
    expect(screen.getByText("成为好友：2026年3月5日")).toBeTruthy();
  });

  it("好友上下线时，资料页的在线状态实时变化", async () => {
    await render(<FriendProfileScreen />);
    await act(async () => useFriendsStore.getState().presenceChanged("u1", false));
    expect(screen.getByText("离线")).toBeTruthy();
  });

  it("好友已不在列表中：提示并且没有操作按钮", async () => {
    await act(async () => useFriendsStore.setState({ friends: [] }));
    await render(<FriendProfileScreen />);
    expect(screen.getByText("对方已不在你的好友列表中")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "发消息" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更多操作" })).toBeNull();
  });
});

describe("发消息", () => {
  it("之前没有私聊：创建后进入聊天页", async () => {
    createDirect.mockResolvedValue(detail("d-new", 0));
    await render(<FriendProfileScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "发消息" }));
    await act(async () => {});
    expect(createDirect).toHaveBeenCalledWith("u1");
    expect(mockPush).toHaveBeenCalledWith("/chat/d-new");
  });

  it("已有私聊：进入原会话", async () => {
    createDirect.mockResolvedValue(detail("d-old", 5));
    await render(<FriendProfileScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "发消息" }));
    await act(async () => {});
    expect(mockPush).toHaveBeenCalledWith("/chat/d-old");
  });

  it("创建私聊失败：显示错误，不跳转", async () => {
    createDirect.mockRejectedValue(new api.ApiError(403, api.ErrorCode.FORBIDDEN, "只能与好友私聊", null, "req"));
    await render(<FriendProfileScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "发消息" }));
    expect(await screen.findByText("只能与好友私聊")).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

/** 右上角“更多操作”里的“删除好友”，点开二次确认框。 */
async function askDelete() {
  await fireEvent.press(screen.getByRole("button", { name: "更多操作" }));
  await fireEvent.press(screen.getByRole("button", { name: "删除好友" }));
}

describe("删除好友", () => {
  it("二次确认：取消不调用接口；确认后调用 removeFriend，好友从列表移除、私聊不能再发送，并返回", async () => {
    useConversationsStore.setState({ conversations: [directSummary("d1", 3)] });
    removeFriend.mockResolvedValue(undefined as never);
    await render(<FriendProfileScreen />);

    await askDelete();
    expect(screen.getByText(/^删除好友 Alice？/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(removeFriend).not.toHaveBeenCalled();

    await askDelete();
    await fireEvent.press(screen.getByRole("button", { name: "删除" }));
    await act(async () => {});
    expect(removeFriend).toHaveBeenCalledWith("u1");
    expect(useFriendsStore.getState().friends).toEqual([]);
    expect(useConversationsStore.getState().conversations[0]?.canSend).toBe(false);
    expect(mockBack).toHaveBeenCalled();
  });

  it("409000：先刷新好友列表，再显示服务端的提示，不返回", async () => {
    removeFriend.mockRejectedValue(new api.ApiError(409, api.ErrorCode.CONFLICT, "你们已经不是好友了", null, "req"));
    listFriends.mockResolvedValue([]);
    await render(<FriendProfileScreen />);
    await askDelete();
    await fireEvent.press(screen.getByRole("button", { name: "删除" }));
    expect(await screen.findByText("你们已经不是好友了")).toBeTruthy();
    expect(listFriends).toHaveBeenCalledTimes(2);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("网络失败：显示错误，好友仍在列表中", async () => {
    removeFriend.mockRejectedValue(new Error("断网"));
    await render(<FriendProfileScreen />);
    await askDelete();
    await fireEvent.press(screen.getByRole("button", { name: "删除" }));
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(useFriendsStore.getState().friends).toHaveLength(1);
  });
});
