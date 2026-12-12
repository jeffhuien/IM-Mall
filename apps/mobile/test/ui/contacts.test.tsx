// “联系人”标签：好友列表、在线状态、角标、群聊切换，以及加载中、失败、空列表三种状态。
import type { ConversationSummary, Friend } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import ContactsTab from "../../app/(tabs)/contacts";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listFriends: jest.fn(),
  pendingRequestCount: jest.fn(),
  listConversations: jest.fn(),
  createDirect: jest.fn(),
  removeFriend: jest.fn(),
}));

const listFriends = jest.mocked(api.listFriends);
const pendingRequestCount = jest.mocked(api.pendingRequestCount);
const listConversations = jest.mocked(api.listConversations);

const friend = (id: string, displayName: string, extra: Partial<Friend> = {}): Friend => ({
  id,
  username: id,
  displayName,
  avatarUrl: null,
  isBot: false,
  friendSince: "2026-01-01T00:00:00Z",
  online: false,
  ...extra,
});
const group = (id: string, title: string): ConversationSummary =>
  ({
    id,
    type: "group",
    title,
    peer: null,
    memberCount: 5,
    lastSeq: 1,
    lastMessage: null,
    lastMessageAt: "2026-02-01T00:00:00Z",
    createdAt: "2026-01-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
  }) as ConversationSummary;

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listFriends.mockReset().mockResolvedValue([]);
  pendingRequestCount.mockReset().mockResolvedValue(0);
  listConversations.mockReset().mockResolvedValue([]);
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
});

describe("好友列表", () => {
  it("显示好友：头像、展示名，在线的好友显示绿点，离线的不显示", async () => {
    listFriends.mockResolvedValue([friend("1", "Alice", { online: true }), friend("2", "Bob")]);
    await render(<ContactsTab />);
    expect(await screen.findByRole("button", { name: "Alice，在线" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bob，离线" })).toBeTruthy();
    expect(screen.getAllByTestId("online-dot")).toHaveLength(1);
    expect(within(screen.getByRole("button", { name: "Alice，在线" })).getByTestId("online-dot")).toBeTruthy();
  });

  it("好友上线或下线（presence.changed）：在线状态实时变化", async () => {
    listFriends.mockResolvedValue([friend("1", "Alice")]);
    await render(<ContactsTab />);
    await screen.findByRole("button", { name: "Alice，离线" });
    await act(async () => useFriendsStore.getState().presenceChanged("1", true));
    expect(screen.getByRole("button", { name: "Alice，在线" })).toBeTruthy();
    await act(async () => useFriendsStore.getState().presenceChanged("1", false));
    expect(screen.getByRole("button", { name: "Alice，离线" })).toBeTruthy();
  });

  it("点好友：进入他的资料页", async () => {
    listFriends.mockResolvedValue([friend("1", "Alice")]);
    await render(<ContactsTab />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alice，离线" }));
    expect(mockPush).toHaveBeenCalledWith("/friend/1");
  });

  it("加载中显示转圈；没有好友显示空状态", async () => {
    let resolve!: (list: Friend[]) => void;
    listFriends.mockReturnValue(new Promise(r => (resolve = r)));
    await render(<ContactsTab />);
    expect(screen.queryByText("还没有好友")).toBeNull();
    await act(async () => resolve([]));
    expect(await screen.findByText("还没有好友")).toBeTruthy();
  });

  it("加载失败：显示错误，点“重试”重新加载", async () => {
    listFriends.mockRejectedValueOnce(new Error("断网"));
    await render(<ContactsTab />);
    expect(await screen.findByText("好友加载失败")).toBeTruthy();
    listFriends.mockResolvedValue([friend("1", "Alice")]);
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "Alice，离线" })).toBeTruthy();
  });
});

describe("分组与搜索", () => {
  it("好友按首字母分组：英文取首字母，中文取拼音首字母，其余归到 #", async () => {
    listFriends.mockResolvedValue([friend("1", "张三"), friend("2", "Bob"), friend("3", "123"), friend("4", "anna")]);
    await render(<ContactsTab />);
    await screen.findByRole("button", { name: "张三，离线" });
    // 字母标题（A、B、Z、#）按顺序排在各自的好友前面；头像首字也是字母，所以这里只核对好友的顺序。
    const names = screen.getAllByRole("button", { name: /，离线$/ }).map(node => node.props.accessibilityLabel);
    expect(names).toEqual(["anna，离线", "Bob，离线", "张三，离线", "123，离线"]);
    expect(screen.getByText("Z")).toBeTruthy(); // 张三的头像首字是“张”，所以这个 Z 只可能是分组标题
    expect(screen.getByText("4 位好友 · 长按可发消息或删除")).toBeTruthy();
  });

  it("显示在线人数；搜索按名字过滤，没有匹配时提示", async () => {
    listFriends.mockResolvedValue([friend("1", "Alice", { online: true }), friend("2", "Bob")]);
    await render(<ContactsTab />);
    await screen.findByRole("button", { name: "Alice，在线" });
    expect(screen.getByText("1 位好友在线")).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "bo");
    expect(screen.queryByRole("button", { name: "Alice，在线" })).toBeNull();
    expect(screen.getByRole("button", { name: "Bob，离线" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新的朋友" })).toBeNull(); // 搜索时不显示入口

    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "zzz");
    expect(screen.getByText("没有名称包含“zzz”的好友")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "清空搜索" }));
    expect(screen.getByRole("button", { name: "Alice，在线" })).toBeTruthy();
  });
});

describe("长按好友", () => {
  async function openSheet() {
    listFriends.mockResolvedValue([friend("1", "Alice")]);
    await render(<ContactsTab />);
    await fireEvent(await screen.findByRole("button", { name: "Alice，离线" }), "longPress");
  }

  it("“查看资料”进入资料页", async () => {
    await openSheet();
    await fireEvent.press(screen.getByRole("button", { name: "查看资料" }));
    expect(mockPush).toHaveBeenCalledWith("/friend/1");
  });

  it("“发消息”创建或获取私聊后进入聊天页", async () => {
    jest.mocked(api.createDirect).mockResolvedValue({ id: "d1", type: "direct", lastSeq: 0, members: [], peer: null, memberCount: 2, createdAt: "2026-01-01T00:00:00Z" } as never);
    await openSheet();
    await fireEvent.press(screen.getByRole("button", { name: "发消息" }));
    await act(async () => {});
    expect(api.createDirect).toHaveBeenCalledWith("1");
    expect(mockPush).toHaveBeenCalledWith("/chat/d1");
  });

  it("“删除好友”先二次确认，确认后调用接口并移出列表", async () => {
    jest.mocked(api.removeFriend).mockResolvedValue(undefined as never);
    await openSheet();
    await fireEvent.press(screen.getByRole("button", { name: "删除好友" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(api.removeFriend).not.toHaveBeenCalled();

    await fireEvent(screen.getByRole("button", { name: "Alice，离线" }), "longPress");
    await fireEvent.press(screen.getByRole("button", { name: "删除好友" }));
    await fireEvent.press(screen.getByRole("button", { name: "删除" }));
    await act(async () => {});
    expect(api.removeFriend).toHaveBeenCalledWith("1");
    expect(screen.queryByRole("button", { name: "Alice，离线" })).toBeNull();
  });
});

describe("入口与角标", () => {
  it("“新的朋友”显示待处理数，Web 端发来申请（friend.request.created）后实时加 1；点击进入对应页面", async () => {
    pendingRequestCount.mockResolvedValue(2);
    await render(<ContactsTab />);
    expect(await screen.findByText("2")).toBeTruthy();
    await act(async () => useFriendsStore.getState().requestReceived());
    expect(screen.getByText("3")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "新的朋友" }));
    expect(mockPush).toHaveBeenCalledWith("/new-friends");
    await fireEvent.press(screen.getAllByRole("button", { name: "添加好友" })[0]!);
    expect(mockPush).toHaveBeenCalledWith("/add-friend");
  });

  it("没有待处理申请：不显示角标", async () => {
    await render(<ContactsTab />);
    await screen.findByText("还没有好友");
    expect(screen.queryByTestId("pending-badge")).toBeNull();
  });
});

describe("群聊", () => {
  it("切到“群聊”：显示当前加入的群（被移出的不显示），点击进入群聊", async () => {
    listConversations.mockResolvedValue([group("g1", "项目组"), group("g2", "已被移出"), { ...group("d1", ""), type: "direct" } as ConversationSummary]);
    await render(<ContactsTab />);
    await screen.findByText("还没有好友");
    await act(async () => useConversationsStore.getState().refresh());
    await act(async () => useConversationsStore.getState().removed("g2"));

    await fireEvent.press(screen.getByRole("tab", { name: "群聊" }));
    expect(screen.getByRole("button", { name: "项目组" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "已被移出" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "项目组" }));
    expect(mockPush).toHaveBeenCalledWith("/chat/g1");
  });

  it("没有加入任何群：显示空状态", async () => {
    await render(<ContactsTab />);
    await act(async () => useConversationsStore.getState().refresh());
    await fireEvent.press(screen.getByRole("tab", { name: "群聊" }));
    expect(await screen.findByText("还没有加入群聊")).toBeTruthy();
  });

  it("会话列表加载失败：显示错误，点“重试”重新加载", async () => {
    listConversations.mockRejectedValueOnce(new Error("断网"));
    await render(<ContactsTab />);
    await act(async () =>
      useConversationsStore
        .getState()
        .refresh()
        .catch(() => {}),
    );
    await fireEvent.press(screen.getByRole("tab", { name: "群聊" }));
    expect(await screen.findByText("群聊加载失败")).toBeTruthy();
    listConversations.mockResolvedValue([group("g1", "项目组")]);
    await fireEvent.press(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "项目组" })).toBeTruthy();
  });
});

describe("发起群聊入口", () => {
  it("顶部有“发起群聊”入口（没有群时也有），点了进入建群页", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [] });
    await render(<ContactsTab />);
    await fireEvent.press(screen.getByRole("tab", { name: "群聊" }));
    await fireEvent.press(await screen.findByRole("button", { name: "发起群聊" }));
    expect(mockPush).toHaveBeenCalledWith("/group-create");
  });

  it("群聊行右侧的“更多”进入群资料；自己是群主或管理员时显示身份标签", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [{ ...group("g1", "项目组"), myRole: "owner" } as ConversationSummary] });
    await render(<ContactsTab />);
    await fireEvent.press(screen.getByRole("tab", { name: "群聊" }));
    expect(screen.getByText("群主")).toBeTruthy();
    expect(screen.getByText("5 人")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "项目组 的群聊资料" }));
    expect(mockPush).toHaveBeenCalledWith("/group/g1");
  });
});
