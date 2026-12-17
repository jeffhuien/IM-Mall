// 添加好友页：可能认识的人、按关键词查找（分页）、关系显示、发送申请（附言、错误处理）、同意对方的申请。
import { ApiError, ErrorCode, type FriendRequest, type UserSearchResult } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AddFriendScreen from "../../app/add-friend";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useFriendsStore } from "../../src/stores/friends";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack, push: mockPush }) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listDemoAccounts: jest.fn(),
  searchUsers: jest.fn(),
  sendFriendRequest: jest.fn(),
  handleFriendRequest: jest.fn(),
  listFriends: jest.fn(),
  pendingRequestCount: jest.fn(),
}));

const listDemoAccounts = jest.mocked(api.listDemoAccounts);
const searchUsers = jest.mocked(api.searchUsers);
const sendFriendRequest = jest.mocked(api.sendFriendRequest);
const handleFriendRequest = jest.mocked(api.handleFriendRequest);
const listFriends = jest.mocked(api.listFriends);

const ME = { id: "me", username: "me", displayName: "小明", email: null, avatarUrl: null };
const user = (username: string, extra: Partial<UserSearchResult> = {}): UserSearchResult => ({
  id: `id-${username}`,
  username,
  displayName: username.toUpperCase(),
  avatarUrl: null,
  isBot: false,
  relation: "none",
  pendingRequestId: null,
  ...extra,
});
const page = (rows: UserSearchResult[], total = rows.length) => ({ rows, page: 1, pageSize: 20, total });
const sentRequest = (to: UserSearchResult, status: FriendRequest["status"] = "pending"): FriendRequest => ({
  id: "r1",
  requester: { id: "me", username: "me", displayName: "小明", avatarUrl: null, isBot: false },
  addressee: to,
  message: "",
  status,
  createdAt: "2026-02-01T00:00:00Z",
  handledAt: status === "accepted" ? "2026-02-01T00:00:01Z" : null,
});
const apiError = (status: number, code: number, message: string, data: unknown = null) => new ApiError(status, code, message, data, "req");

const searchInput = () => screen.getByLabelText("搜索关键词");
async function search(keyword: string) {
  await fireEvent.changeText(searchInput(), keyword);
  await fireEvent.press(screen.getByRole("button", { name: "搜索" }));
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listDemoAccounts.mockReset().mockResolvedValue({ password: "x", rows: [] });
  searchUsers.mockReset().mockResolvedValue(page([]));
  sendFriendRequest.mockReset();
  handleFriendRequest.mockReset();
  listFriends.mockReset().mockResolvedValue([]);
  jest.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  useAuthStore.setState({ status: "authenticated", user: ME });
});

describe("我的用户名与入口", () => {
  it("显示我的用户名，点“复制”复制到剪贴板；搜索时不显示", async () => {
    await render(<AddFriendScreen />);
    expect(screen.getByText("我的用户名")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "复制用户名" }));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("me");
    expect(await screen.findByText("已复制用户名")).toBeTruthy();

    searchUsers.mockResolvedValue(page([user("alice")]));
    await search("alice");
    await screen.findByText("ALICE");
    expect(screen.queryByText("我的用户名")).toBeNull();
  });

  it("右上角“新的朋友”进入申请列表", async () => {
    await render(<AddFriendScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "新的朋友" }));
    expect(mockPush).toHaveBeenCalledWith("/new-friends");
  });
});

describe("可能认识的人", () => {
  it("没有搜索时显示演示账号中除自己以外的人，并按各自的关系显示按钮", async () => {
    listDemoAccounts.mockResolvedValue({
      password: "x",
      rows: [
        { username: "me", displayName: "小明" },
        { username: "alice", displayName: "Alice" },
        { username: "bob", displayName: "Bob" },
      ],
    });
    searchUsers.mockImplementation(async ({ keyword }) => page(keyword === "alice" ? [user("alice", { relation: "friend" }), user("alice2")] : [user("bob")]));
    await render(<AddFriendScreen />);

    expect(await screen.findByText("可能认识的人")).toBeTruthy();
    expect(screen.getByText("ALICE")).toBeTruthy();
    expect(screen.getByText("BOB")).toBeTruthy();
    expect(screen.queryByText("ME")).toBeNull();
    expect(screen.queryByText("ALICE2")).toBeNull(); // 只取用户名完全相同的那个
    expect(searchUsers).not.toHaveBeenCalledWith(expect.objectContaining({ keyword: "me" }));
    expect(screen.getByText("已是好友")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加 BOB" })).toBeTruthy();
  });

  it("加载中显示转圈；加载失败显示原因并可重试；没有可推荐的人显示空状态", async () => {
    listDemoAccounts.mockRejectedValueOnce(new Error("断网"));
    await render(<AddFriendScreen />);
    expect(await screen.findByText("推荐加载失败")).toBeTruthy();

    listDemoAccounts.mockResolvedValue({ password: "x", rows: [] });
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无推荐")).toBeTruthy();
  });
});

describe("查找", () => {
  it("用关键词查找：调用 searchUsers（第 1 页、每页 20 条，关键词去掉首尾空白），显示昵称和用户名", async () => {
    searchUsers.mockResolvedValue(page([user("alice")]));
    await render(<AddFriendScreen />);
    await search("  ali ");
    expect(await screen.findByText("ALICE")).toBeTruthy();
    expect(screen.getByText("@alice")).toBeTruthy();
    expect(searchUsers).toHaveBeenLastCalledWith({ keyword: "ali", page: 1, pageSize: 20 });
    expect(screen.queryByText("可能认识的人")).toBeNull();
  });

  it("关系显示：已是好友、已申请、对方申请了我（同意）、可添加", async () => {
    searchUsers.mockResolvedValue(
      page([user("amy", { relation: "friend" }), user("ben", { relation: "request_sent" }), user("cat", { relation: "request_received", pendingRequestId: "r9" }), user("dan")]),
    );
    await render(<AddFriendScreen />);
    await search("x");
    await screen.findByText("AMY");
    expect(screen.getByText("已是好友")).toBeTruthy();
    expect(screen.getByText("已申请")).toBeTruthy();
    expect(screen.getByRole("button", { name: "同意 CAT 的申请" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加 DAN" })).toBeTruthy();
  });

  it("好友列表里已有这个人时，即使服务端关系是无也显示已是好友", async () => {
    listFriends.mockResolvedValue([{ id: "id-amy", username: "amy", displayName: "AMY", avatarUrl: null, isBot: false, friendSince: "2026-01-01T00:00:00Z", online: false }]);
    await useFriendsStore.getState().refresh();
    searchUsers.mockResolvedValue(page([user("amy")]));
    await render(<AddFriendScreen />);
    await search("amy");
    expect(await screen.findByText("已是好友")).toBeTruthy();
  });

  it("服务端说已是好友、本地好友列表里没有：重新拉取好友列表", async () => {
    searchUsers.mockResolvedValue(page([user("amy", { relation: "friend" })]));
    await render(<AddFriendScreen />);
    listFriends.mockClear();
    await search("amy");
    await screen.findByText("AMY");
    expect(listFriends).toHaveBeenCalledTimes(1);
  });

  it("关键词为空：提示，不请求", async () => {
    await render(<AddFriendScreen />);
    searchUsers.mockClear();
    await search("   ");
    expect(screen.getByText("请输入要查找的昵称或用户名")).toBeTruthy();
    expect(searchUsers).not.toHaveBeenCalled();
  });

  it("没有结果显示空状态；失败显示原因，重试后成功", async () => {
    await render(<AddFriendScreen />);
    await search("nobody");
    expect(await screen.findByText("没有找到相关用户")).toBeTruthy();

    searchUsers.mockRejectedValueOnce(apiError(500, ErrorCode.INTERNAL_ERROR, "服务器错误"));
    await search("alice");
    expect(await screen.findByText("查找失败")).toBeTruthy();
    expect(screen.getByText(/服务器错误/)).toBeTruthy();

    searchUsers.mockResolvedValue(page([user("alice")]));
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("ALICE")).toBeTruthy();
  });

  it("加载中显示转圈", async () => {
    let resolve!: (value: ReturnType<typeof page>) => void;
    await render(<AddFriendScreen />);
    searchUsers.mockReturnValue(new Promise(r => (resolve = r)) as never);
    await search("alice");
    expect(screen.queryByText("没有找到相关用户")).toBeNull();
    await act(async () => resolve(page([user("alice")])));
    expect(await screen.findByText("ALICE")).toBeTruthy();
  });

  it("分页：结果不足总数时显示“加载更多”，点击后请求下一页并追加，加载完后按钮消失", async () => {
    // 用很少的行表示“每页一部分、总数更多”（列表只渲染屏幕附近的行，行多了测试里看不到后面的）。
    const first = [user("u0"), user("u1"), user("u2")];
    const second = [user("v0"), user("v1")];
    searchUsers.mockResolvedValueOnce(page(first, 5)).mockResolvedValueOnce({ ...page(second, 5), page: 2 });
    await render(<AddFriendScreen />);
    await search("u");
    await screen.findByText("U0");
    expect(screen.queryByText("V0")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText("V1")).toBeTruthy();
    expect(searchUsers).toHaveBeenLastCalledWith({ keyword: "u", page: 2, pageSize: 20 });
    expect(screen.getByText("U0")).toBeTruthy(); // 第 1 页的结果保留
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("加载更多失败：显示原因，已有结果保留，可再点一次", async () => {
    searchUsers.mockResolvedValueOnce(page([user("u0"), user("u1")], 3)).mockRejectedValueOnce(apiError(500, ErrorCode.INTERNAL_ERROR, "服务器错误"));
    await render(<AddFriendScreen />);
    await search("u");
    await screen.findByText("U0");
    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(/服务器错误/)).toBeTruthy();
    expect(screen.getByText("U0")).toBeTruthy();

    searchUsers.mockResolvedValueOnce({ ...page([user("v0")], 3), page: 2 });
    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText("V0")).toBeTruthy();
    expect(searchUsers).toHaveBeenLastCalledWith({ keyword: "u", page: 2, pageSize: 20 });
  });

  it("清空关键词：回到“可能认识的人”", async () => {
    listDemoAccounts.mockResolvedValue({ password: "x", rows: [{ username: "alice", displayName: "Alice" }] });
    searchUsers.mockResolvedValue(page([user("alice")]));
    await render(<AddFriendScreen />);
    await screen.findByText("可能认识的人");
    await search("zzz");
    await waitFor(() => expect(screen.queryByText("可能认识的人")).toBeNull());
    await fireEvent.changeText(searchInput(), "");
    expect(await screen.findByText("可能认识的人")).toBeTruthy();
  });
});

async function openDialog() {
  searchUsers.mockResolvedValue(page([user("alice")]));
  await render(<AddFriendScreen />);
  await search("alice");
  await fireEvent.press(await screen.findByRole("button", { name: "添加 ALICE" }));
}

describe("发送好友申请", () => {
  it("点“添加”：弹出申请框，附言默认“你好，我是 自己的昵称”", async () => {
    await openDialog();
    expect(screen.getByLabelText("验证消息").props.value).toBe("你好，我是 小明");
    expect(screen.getByLabelText("验证消息").props.maxLength).toBe(200);
  });

  it("点“取消”：关闭申请框，不发送", async () => {
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("验证消息")).toBeNull();
    expect(sendFriendRequest).not.toHaveBeenCalled();
  });

  it("发送：用对方 id 和（去掉首尾空白的）附言调用接口，成功后按钮变为“已申请”并提示", async () => {
    sendFriendRequest.mockResolvedValue(sentRequest(user("alice")));
    await openDialog();
    await fireEvent.changeText(screen.getByLabelText("验证消息"), "  我是同学  ");
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    await waitFor(() => expect(screen.queryByLabelText("验证消息")).toBeNull());
    expect(sendFriendRequest).toHaveBeenCalledWith("id-alice", "我是同学");
    expect(screen.getByText("已申请")).toBeTruthy();
    expect(screen.getByText("好友申请已发送，等待对方验证")).toBeTruthy();
  });

  it("对方通过申请成为好友后，“等待对方验证”的提示不再显示", async () => {
    sendFriendRequest.mockResolvedValue(sentRequest(user("alice")));
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("好友申请已发送，等待对方验证")).toBeTruthy();

    await act(async () =>
      useFriendsStore.getState().requestAccepted({ id: "id-alice", username: "alice", displayName: "ALICE", avatarUrl: null, isBot: false, online: false, friendSince: "2026-02-01T00:00:00Z" }),
    );
    expect(screen.queryByText("好友申请已发送，等待对方验证")).toBeNull();
    expect(screen.getByText("已是好友")).toBeTruthy();
  });

  it("附言可以为空", async () => {
    sendFriendRequest.mockResolvedValue(sentRequest(user("alice")));
    await openDialog();
    await fireEvent.changeText(screen.getByLabelText("验证消息"), "");
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    await waitFor(() => expect(sendFriendRequest).toHaveBeenCalledWith("id-alice", ""));
  });

  it("对方也申请过（返回 accepted）：直接成为好友，好友列表里出现这个人", async () => {
    sendFriendRequest.mockResolvedValue(sentRequest(user("alice"), "accepted"));
    listFriends.mockResolvedValue([{ id: "id-alice", username: "alice", displayName: "ALICE", avatarUrl: null, isBot: false, friendSince: "2026-02-01T00:00:01Z", online: true }]);
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("对方也向你发送过申请，已直接成为好友")).toBeTruthy();
    expect(screen.getByText("已是好友")).toBeTruthy();
    expect(useFriendsStore.getState().friends.map(friend => friend.id)).toEqual(["id-alice"]);
  });

  it("发送中不能重复提交", async () => {
    let resolve!: (value: FriendRequest) => void;
    sendFriendRequest.mockReturnValue(new Promise(r => (resolve = r)));
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(sendFriendRequest).toHaveBeenCalledTimes(1);
    expect(screen.getByText("发送中…")).toBeTruthy();
    await act(async () => resolve(sentRequest(user("alice"))));
  });

  it("频率限制（429000）：申请框里显示原因和多久后可以再次申请，申请框保持打开", async () => {
    sendFriendRequest.mockRejectedValue(apiError(429, ErrorCode.TOO_MANY_REQUESTS, "今天发出的好友申请过多，请稍后再试", { retryAfter: 7200 }));
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("今天发出的好友申请过多，请稍后再试（约 2 小时后可以再次申请）")).toBeTruthy();
    expect(screen.getByLabelText("验证消息")).toBeTruthy();
    expect(screen.getByRole("button", { name: "发送申请" }).props.accessibilityState.disabled).toBe(false); // 可以修改后重试
  });

  it("其他错误显示服务端的提示，网络错误显示通用提示", async () => {
    sendFriendRequest.mockRejectedValueOnce(apiError(404, ErrorCode.NOT_FOUND, "用户不存在")).mockRejectedValueOnce(new Error("断网"));
    await openDialog();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("用户不存在")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
  });

  it("409000（如已经是好友）：先刷新好友列表和查找结果，再显示原因", async () => {
    sendFriendRequest.mockRejectedValue(apiError(409, ErrorCode.CONFLICT, "你们已经是好友"));
    await openDialog();
    listFriends.mockClear();
    searchUsers.mockClear();
    listFriends.mockResolvedValue([{ id: "id-alice", username: "alice", displayName: "ALICE", avatarUrl: null, isBot: false, friendSince: "2026-02-01T00:00:01Z", online: false }]);
    searchUsers.mockResolvedValue(page([user("alice", { relation: "friend" })]));
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    expect(await screen.findByText("你们已经是好友")).toBeTruthy();
    expect(listFriends).toHaveBeenCalled();
    expect(searchUsers).toHaveBeenCalledWith({ keyword: "alice", page: 1, pageSize: 20 });
    expect(useFriendsStore.getState().friends.map(friend => friend.id)).toEqual(["id-alice"]);
  });
});

async function openIncoming() {
  searchUsers.mockResolvedValue(page([user("carol", { relation: "request_received", pendingRequestId: "r9" })]));
  await render(<AddFriendScreen />);
  await search("carol");
  return screen.findByRole("button", { name: "同意 CAROL 的申请" });
}

describe("同意对方的申请", () => {
  it("点“同意”：用申请 id 调用接口，成功后显示已是好友并提示", async () => {
    handleFriendRequest.mockResolvedValue({
      ...sentRequest(user("carol"), "accepted"),
      requester: user("carol"),
      addressee: { id: "me", username: "me", displayName: "小明", avatarUrl: null, isBot: false },
    });
    listFriends.mockResolvedValue([{ id: "id-carol", username: "carol", displayName: "CAROL", avatarUrl: null, isBot: false, friendSince: "2026-02-01T00:00:01Z", online: true }]);
    await fireEvent.press(await openIncoming());
    expect(handleFriendRequest).toHaveBeenCalledWith("r9", "accepted");
    expect(await screen.findByText("已是好友")).toBeTruthy();
    expect(screen.getByText("已添加 CAROL 为好友，可以开始聊天了")).toBeTruthy();
    expect(useFriendsStore.getState().friends.map(friend => friend.id)).toContain("id-carol");
  });

  it("失败：显示原因；409000（已处理）时重新加载查找结果", async () => {
    handleFriendRequest.mockRejectedValue(apiError(409, ErrorCode.CONFLICT, "该申请已处理"));
    const button = await openIncoming();
    searchUsers.mockClear();
    searchUsers.mockResolvedValue(page([user("carol", { relation: "friend" })]));
    await fireEvent.press(button);
    expect(await screen.findByText("该申请已处理")).toBeTruthy();
    await waitFor(() => expect(searchUsers).toHaveBeenCalledWith({ keyword: "carol", page: 1, pageSize: 20 }));
    expect(await screen.findByText("已是好友")).toBeTruthy();
  });
});

it("点返回：回到上一页", async () => {
  await render(<AddFriendScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "返回" }));
  expect(mockBack).toHaveBeenCalled();
});
