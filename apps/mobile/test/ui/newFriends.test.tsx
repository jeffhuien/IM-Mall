// 新的朋友页：收到和发出的申请、同意 / 拒绝 / 重新申请、实时更新、游标分页，以及加载中、失败、空三种状态。
import { ApiError, ErrorCode, type Friend, type FriendRequest, type FriendRequestPage } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import NewFriendsScreen from "../../app/new-friends";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useFriendsStore } from "../../src/stores/friends";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack, push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listFriendRequests: jest.fn(),
  sendFriendRequest: jest.fn(),
  handleFriendRequest: jest.fn(),
  listFriends: jest.fn(),
  pendingRequestCount: jest.fn(),
}));

const listFriendRequests = jest.mocked(api.listFriendRequests);
const sendFriendRequest = jest.mocked(api.sendFriendRequest);
const handleFriendRequest = jest.mocked(api.handleFriendRequest);
const listFriends = jest.mocked(api.listFriends);
const pendingRequestCount = jest.mocked(api.pendingRequestCount);

const ME = { id: "me", username: "me", displayName: "小明", email: null, avatarUrl: null };
const brief = (name: string) => ({ id: `id-${name}`, username: name, displayName: name, avatarUrl: null, isBot: false });
const meBrief = { id: "me", username: "me", displayName: "小明", avatarUrl: null, isBot: false };
/** 别人发给我的申请。 */
const incoming = (name: string, extra: Partial<FriendRequest> = {}): FriendRequest => ({
  id: `in-${name}`,
  requester: brief(name),
  addressee: meBrief,
  message: `我是${name}`,
  status: "pending",
  createdAt: "2026-02-01T00:00:00Z",
  handledAt: null,
  ...extra,
});
/** 我发给别人的申请。 */
const outgoing = (name: string, extra: Partial<FriendRequest> = {}): FriendRequest => ({
  id: `out-${name}`,
  requester: meBrief,
  addressee: brief(name),
  message: "",
  status: "pending",
  createdAt: "2026-01-01T00:00:00Z",
  handledAt: null,
  ...extra,
});
const feed = (rows: FriendRequest[], nextCursor: string | null = null): FriendRequestPage => ({ rows, nextCursor, hasMore: nextCursor !== null });
const apiError = (status: number, code: number, message: string, data: unknown = null) => new ApiError(status, code, message, data, "req");
const friendOf = (name: string): Friend => ({ ...brief(name), friendSince: "2026-02-01T00:00:01Z", online: false });

/** 设置两个方向的申请列表。 */
function serve(received: FriendRequest[], sent: FriendRequest[], cursors: { received?: string; sent?: string } = {}) {
  listFriendRequests.mockImplementation(async params => {
    if (params.cursor) return feed([], null);
    return params.direction === "received" ? feed(received, cursors.received ?? null) : feed(sent, cursors.sent ?? null);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listFriendRequests.mockReset();
  sendFriendRequest.mockReset();
  handleFriendRequest.mockReset();
  listFriends.mockReset().mockResolvedValue([]);
  pendingRequestCount.mockReset().mockResolvedValue(0);
  serve([], []);
  useAuthStore.setState({ status: "authenticated", user: ME });
});

/** 切到“发出的”标签。 */
const showSent = () => fireEvent.press(screen.getByRole("tab", { name: "发出的" }));

describe("申请列表", () => {
  it("收到的和发出的各取第 1 页（每页 20 条）；分“收到的”“发出的”两个标签，各自按时间从新到旧显示对方、附言、说明", async () => {
    serve(
      [incoming("alice", { createdAt: "2026-02-01T00:00:00Z" }), incoming("amy", { createdAt: "2026-03-01T00:00:00Z" })],
      [outgoing("bob", { createdAt: "2026-03-01T00:00:00Z", message: "交个朋友" })],
    );
    await render(<NewFriendsScreen />);
    await screen.findByText("alice");
    expect(listFriendRequests).toHaveBeenCalledWith({ direction: "received", limit: 20 });
    expect(listFriendRequests).toHaveBeenCalledWith({ direction: "sent", limit: 20 });
    expect(screen.getByText("请求添加你为好友：我是alice")).toBeTruthy();
    expect(screen.queryByText("bob")).toBeNull();
    const names = screen.getAllByText(/^(alice|amy)$/).map(node => node.props.children);
    expect(names).toEqual(["amy", "alice"]); // amy 的申请更新，排在前面

    await showSent();
    expect(screen.getByText("你发出的申请：交个朋友")).toBeTruthy();
    expect(screen.queryByText("alice")).toBeNull();
  });

  it("“收到的”标签上显示待处理的申请数", async () => {
    serve([incoming("amy"), incoming("ann", { status: "accepted" })], []);
    await render(<NewFriendsScreen />);
    await screen.findByText("amy");
    expect(screen.getByLabelText("1 个待处理")).toBeTruthy();
  });

  it("状态文案：收到的待处理显示拒绝 / 同意；发出的待处理“等待验证”；已同意“已同意”；收到的已拒绝“已拒绝”；发出的被拒绝“对方已拒绝”", async () => {
    serve(
      [incoming("amy"), incoming("ann", { status: "accepted" }), incoming("art", { status: "rejected" })],
      [
        outgoing("ben", { createdAt: "2026-01-02T00:00:00Z" }),
        outgoing("bob", { status: "accepted", createdAt: "2026-01-03T00:00:00Z" }),
        outgoing("bill", { status: "rejected", createdAt: "2026-01-04T00:00:00Z" }),
      ],
    );
    await render(<NewFriendsScreen />);
    await screen.findByText("amy");
    expect(screen.getByRole("button", { name: "同意 amy" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "拒绝 amy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "同意 ann" })).toBeNull();
    expect(screen.getAllByText("已同意")).toHaveLength(1);
    expect(screen.getByText("已拒绝")).toBeTruthy();

    await showSent();
    expect(screen.getByText("等待验证")).toBeTruthy();
    expect(screen.getAllByText("已同意")).toHaveLength(1);
    expect(screen.getByText("对方已拒绝")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "同意 ben" })).toBeNull(); // 自己发出的没有同意 / 拒绝
  });

  it("加载中显示转圈；没有申请显示空状态", async () => {
    let resolve!: (value: FriendRequestPage) => void;
    listFriendRequests.mockReturnValue(new Promise(r => (resolve = r)));
    await render(<NewFriendsScreen />);
    expect(screen.queryByText("还没有好友申请")).toBeNull();
    await act(async () => resolve(feed([])));
    expect(await screen.findByText("还没有好友申请")).toBeTruthy();
  });

  it("加载失败：显示原因，重试后显示列表", async () => {
    listFriendRequests.mockRejectedValue(apiError(500, ErrorCode.INTERNAL_ERROR, "服务器错误"));
    await render(<NewFriendsScreen />);
    expect(await screen.findByText("好友申请加载失败")).toBeTruthy();
    expect(screen.getByText(/服务器错误/)).toBeTruthy();

    serve([incoming("alice")], []);
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("alice")).toBeTruthy();
  });

  it("游标分页：有下一页时显示“加载更多”，用各自的游标请求并追加；没有下一页的方向不请求", async () => {
    serve([incoming("amy")], [outgoing("ben")], { received: "cursor-1" });
    await render(<NewFriendsScreen />);
    await screen.findByText("amy");
    listFriendRequests.mockClear();
    listFriendRequests.mockResolvedValue(feed([incoming("ann", { id: "in-ann", createdAt: "2025-12-01T00:00:00Z" })], null));
    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));

    expect(await screen.findByText("ann")).toBeTruthy();
    expect(listFriendRequests).toHaveBeenCalledTimes(1);
    expect(listFriendRequests).toHaveBeenCalledWith({ direction: "received", cursor: "cursor-1", limit: 20 });
    expect(screen.getByText("amy")).toBeTruthy(); // 之前的保留
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("加载更多失败：显示原因，已有的申请保留", async () => {
    serve([incoming("amy")], [], { received: "cursor-1" });
    await render(<NewFriendsScreen />);
    await screen.findByText("amy");
    listFriendRequests.mockRejectedValue(apiError(500, ErrorCode.INTERNAL_ERROR, "服务器错误"));
    await fireEvent.press(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(/服务器错误/)).toBeTruthy();
    expect(screen.getByText("amy")).toBeTruthy();
  });
});

describe("同意与拒绝", () => {
  it("同意：用申请 id 和 accepted 调用接口，该行变为“已同意”，提示可以聊天，对方出现在好友列表，待处理数减 1", async () => {
    pendingRequestCount.mockResolvedValue(1);
    await useFriendsStore.getState().refresh();
    serve([incoming("alice")], []);
    handleFriendRequest.mockImplementation(async () => {
      serve([incoming("alice", { status: "accepted" })], []); // 服务端已更新，之后重新加载拿到新状态
      return incoming("alice", { status: "accepted", handledAt: "2026-02-01T00:00:01Z" });
    });
    listFriends.mockResolvedValue([friendOf("alice")]);
    pendingRequestCount.mockResolvedValue(0);
    await render(<NewFriendsScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "同意 alice" }));

    expect(await screen.findByText("已添加 alice 为好友，可以开始聊天了")).toBeTruthy();
    expect(handleFriendRequest).toHaveBeenCalledWith("in-alice", "accepted");
    expect(screen.getByText("已同意")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "同意 alice" })).toBeNull();
    expect(useFriendsStore.getState().friends.map(friend => friend.id)).toEqual(["id-alice"]);
    expect(useFriendsStore.getState().pendingReceived).toBe(0);
  });

  it("拒绝：用申请 id 和 rejected 调用接口，该行变为“已拒绝”，不加好友", async () => {
    serve([incoming("alice")], []);
    handleFriendRequest.mockResolvedValue(incoming("alice", { status: "rejected" }));
    await render(<NewFriendsScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "拒绝 alice" }));

    expect(await screen.findByText("已拒绝")).toBeTruthy();
    expect(handleFriendRequest).toHaveBeenCalledWith("in-alice", "rejected");
    expect(useFriendsStore.getState().friends).toEqual([]);
  });

  it("处理中不能重复点击", async () => {
    serve([incoming("alice")], []);
    let resolve!: (value: FriendRequest) => void;
    handleFriendRequest.mockReturnValue(new Promise(r => (resolve = r)));
    await render(<NewFriendsScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "同意 alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "拒绝 alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "同意 alice" }));
    expect(handleFriendRequest).toHaveBeenCalledTimes(1);
    await act(async () => resolve(incoming("alice", { status: "accepted" })));
  });

  it("失败：显示原因，申请仍可再次处理", async () => {
    serve([incoming("alice")], []);
    handleFriendRequest.mockRejectedValue(apiError(409, ErrorCode.CONFLICT, "好友数量已达上限"));
    await render(<NewFriendsScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "同意 alice" }));
    expect(await screen.findByText("好友数量已达上限")).toBeTruthy();
  });

  it("409000（如已在别处处理）：显示原因，并重新加载申请列表和好友列表", async () => {
    serve([incoming("alice")], []);
    handleFriendRequest.mockRejectedValue(apiError(409, ErrorCode.CONFLICT, "该申请已处理"));
    await render(<NewFriendsScreen />);
    const button = await screen.findByRole("button", { name: "同意 alice" });
    serve([incoming("alice", { status: "accepted" })], []);
    listFriends.mockClear();
    await fireEvent.press(button);

    expect(await screen.findByText("该申请已处理")).toBeTruthy();
    expect(await screen.findByText("已同意")).toBeTruthy();
    expect(listFriends).toHaveBeenCalled();
  });
});

describe("重新申请", () => {
  it("只有自己发出且被拒绝的申请有“重新申请”", async () => {
    serve([incoming("amy", { status: "rejected" })], [outgoing("ben", { status: "rejected" }), outgoing("bob")]);
    await render(<NewFriendsScreen />);
    await screen.findByText("amy");
    expect(screen.queryByRole("button", { name: /^重新申请/ })).toBeNull(); // 收到的申请没有“重新申请”
    await showSent();
    expect(screen.getAllByRole("button", { name: /^重新申请/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "重新申请 ben" })).toBeTruthy();
  });

  it("点击后弹出申请框，发送给原来的对方，成功后提示并刷新列表", async () => {
    serve([], [outgoing("bob", { status: "rejected" })]);
    sendFriendRequest.mockResolvedValue(outgoing("bob", { id: "out-bob-2" }));
    await render(<NewFriendsScreen />);
    await showSent();
    await fireEvent.press(await screen.findByRole("button", { name: "重新申请 bob" }));
    expect(screen.getByLabelText("验证消息").props.value).toBe("你好，我是 小明");

    serve([], [outgoing("bob", { id: "out-bob-2", status: "pending", createdAt: "2026-04-01T00:00:00Z" }), outgoing("bob", { status: "rejected" })]);
    await fireEvent.changeText(screen.getByLabelText("验证消息"), "再试一次");
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));

    await waitFor(() => expect(screen.queryByLabelText("验证消息")).toBeNull());
    expect(sendFriendRequest).toHaveBeenCalledWith("id-bob", "再试一次");
    expect(screen.getByText("好友申请已发送，等待对方验证")).toBeTruthy();
    expect(await screen.findByText("等待验证")).toBeTruthy(); // 新的申请出现在列表里
  });

  it("发送失败：申请框里显示原因", async () => {
    serve([], [outgoing("bob", { status: "rejected" })]);
    sendFriendRequest.mockRejectedValue(apiError(429, ErrorCode.TOO_MANY_REQUESTS, "今天发出的好友申请过多，请稍后再试", { retryAfter: 3600 }));
    await render(<NewFriendsScreen />);
    await showSent();
    await fireEvent.press(await screen.findByRole("button", { name: "重新申请 bob" }));
    await fireEvent.press(screen.getByRole("button", { name: "发送申请" }));
    expect(await screen.findByText("今天发出的好友申请过多，请稍后再试（约 1 小时后可以再次申请）")).toBeTruthy();
  });
});

describe("实时更新", () => {
  it("收到新的好友申请（friend.request.created）：新申请出现在列表里", async () => {
    serve([], []);
    await render(<NewFriendsScreen />);
    await screen.findByText("还没有好友申请");

    serve([incoming("alice")], []);
    await act(async () => useFriendsStore.getState().requestReceived());
    expect(await screen.findByRole("button", { name: "同意 alice" })).toBeTruthy();
    expect(screen.queryByText("还没有好友申请")).toBeNull();
  });

  it("自己发出的申请被同意（friend.request.accepted）：该行变为“已同意”", async () => {
    serve([], [outgoing("bob")]);
    await render(<NewFriendsScreen />);
    await showSent();
    await screen.findByText("等待验证");

    serve([], [outgoing("bob", { status: "accepted" })]);
    await act(async () => useFriendsStore.getState().requestAccepted(friendOf("bob")));
    expect(await screen.findByText("已同意")).toBeTruthy();
    expect(screen.queryByText("等待验证")).toBeNull();
  });

  it("实时刷新失败：保留已显示的列表，顶部显示原因", async () => {
    serve([incoming("alice")], []);
    await render(<NewFriendsScreen />);
    await screen.findByText("alice");
    listFriendRequests.mockRejectedValue(apiError(500, ErrorCode.INTERNAL_ERROR, "服务器错误"));
    await act(async () => useFriendsStore.getState().requestReceived());
    expect(await screen.findByText(/服务器错误/)).toBeTruthy();
    expect(screen.getByText("alice")).toBeTruthy();
  });
});

it("点返回：回到上一页", async () => {
  await render(<NewFriendsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "返回" }));
  expect(mockBack).toHaveBeenCalled();
});
