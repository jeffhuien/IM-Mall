// 群资料页（app/group/[conversationId].tsx）：成员与角色、改群名权限、退出群聊（二次确认、群主提示）、实时更新。
import { ApiError, ErrorCode, type ConversationDetail, type ConversationMember, type ConversationSummary } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import GroupInfoScreen from "../../app/group/[conversationId]";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockDismissTo = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, dismissTo: mockDismissTo }),
  useLocalSearchParams: () => ({ conversationId: "g1" }),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), getConversation: jest.fn(), renameGroup: jest.fn(), removeGroupMember: jest.fn() }));

const getConversation = jest.mocked(api.getConversation);
const renameGroup = jest.mocked(api.renameGroup);
const removeGroupMember = jest.mocked(api.removeGroupMember);

const member = (id: string, displayName: string, extra: Partial<ConversationMember> = {}): ConversationMember => ({
  id,
  username: id,
  displayName,
  role: "member",
  muted: false,
  joinedAt: "2026-01-01T00:00:00Z",
  avatarUrl: null,
  isBot: false,
  ...extra,
});
const MEMBERS = [member("u-owner", "老王", { role: "owner" }), member("me", "我"), member("u-admin", "小李", { role: "admin" }), member("u-muted", "小张", { muted: true })];

const summary = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g1",
  type: "group",
  title: "项目组",
  peer: null,
  memberCount: 4,
  lastSeq: 1,
  lastMessage: null,
  lastMessageAt: "2026-02-01T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
  ...extra,
});
const detail = (extra: Partial<ConversationSummary> = {}, members = MEMBERS): ConversationDetail => ({ ...summary(extra), creatorId: "u-owner", members }) as ConversationDetail;

async function open(extra: Partial<ConversationSummary> = {}) {
  useConversationsStore.setState({ status: "ready", conversations: [summary(extra)] });
  getConversation.mockResolvedValue(detail(extra));
  await render(<GroupInfoScreen />);
  await screen.findByText("老王");
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  getConversation.mockReset();
  renameGroup.mockReset();
  removeGroupMember.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me", displayName: "我" } as never });
});

describe("显示", () => {
  it("显示群名、成员数，成员的展示名、角色（群主、管理员）和禁言标记；自己标“（我）”", async () => {
    await open();
    expect(screen.getByText("项目组")).toBeTruthy();
    expect(screen.getByText("4 名成员")).toBeTruthy();
    expect(getConversation).toHaveBeenCalledWith("g1");

    expect(within(screen.getByText("老王").parent!.parent!).getByText("群主")).toBeTruthy();
    expect(within(screen.getByText("小李").parent!.parent!).getByText("管理员")).toBeTruthy();
    expect(within(screen.getByText("小张").parent!.parent!).getByText("已禁言")).toBeTruthy();
    expect(screen.getByText("我（我）")).toBeTruthy();
    // 普通成员没有角色标签；全页只有一个群主、一个管理员、一个已禁言
    expect(screen.getAllByText("群主")).toHaveLength(1);
    expect(screen.getAllByText("管理员")).toHaveLength(1);
    expect(screen.getAllByText("已禁言")).toHaveLength(1);
  });

  it("成员加载中显示加载指示，失败时显示原因并可重试", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [summary()] });
    getConversation.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了")).mockResolvedValue(detail());
    await render(<GroupInfoScreen />);
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("老王")).toBeTruthy();
  });

  it("会话不存在（或已不在群里）：提示，没有操作入口", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [] });
    getConversation.mockRejectedValue(new ApiError(404, ErrorCode.NOT_FOUND, "会话不存在"));
    await render(<GroupInfoScreen />);
    expect(screen.getByText("会话不存在，或你已不在这个会话中")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "退出群聊" })).toBeNull();
  });

  it("返回按钮回到聊天页", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "返回" }));
    expect(mockBack).toHaveBeenCalled();
  });
});

describe("改群名", () => {
  it("普通成员看不到改名入口", async () => {
    await open({ myRole: "member" });
    expect(screen.queryByRole("button", { name: "修改群名" })).toBeNull();
  });

  it.each(["owner", "admin"] as const)("%s 有改名入口：保存时用新群名（去首尾空白）调用接口，列表里的群名随之更新", async role => {
    await open({ myRole: role });
    renameGroup.mockResolvedValue(detail({ title: "新群名", myRole: role }));
    await fireEvent.press(screen.getByRole("button", { name: "修改群名" }));
    expect(screen.getByLabelText("群名称").props.value).toBe("项目组");
    await fireEvent.changeText(screen.getByLabelText("群名称"), "  新群名 ");
    await fireEvent.press(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(renameGroup).toHaveBeenCalledWith("g1", "新群名"));
    await waitFor(() => expect(screen.queryByLabelText("群名称")).toBeNull());
    expect(screen.getByText("新群名")).toBeTruthy();
    expect(useConversationsStore.getState().conversations[0]!.title).toBe("新群名");
  });

  it("群名为空或超过 32 个字时不能保存，并显示字数", async () => {
    await open({ myRole: "owner" });
    await fireEvent.press(screen.getByRole("button", { name: "修改群名" }));
    await fireEvent.changeText(screen.getByLabelText("群名称"), "   ");
    expect(screen.getByRole("button", { name: "保存" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("群名称"), "字".repeat(33));
    expect(screen.getByText("33 / 32")).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("群名称"), "字".repeat(32));
    expect(screen.getByRole("button", { name: "保存" }).props.accessibilityState.disabled).toBe(false);
  });

  it("接口失败（无权限）：弹窗保持打开并显示原因，群名不变", async () => {
    await open({ myRole: "admin" });
    renameGroup.mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "你没有权限修改群名"));
    await fireEvent.press(screen.getByRole("button", { name: "修改群名" }));
    await fireEvent.changeText(screen.getByLabelText("群名称"), "新群名");
    await fireEvent.press(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("你没有权限修改群名")).toBeTruthy();
    expect(screen.getByLabelText("群名称")).toBeTruthy();
    expect(useConversationsStore.getState().conversations[0]!.title).toBe("项目组");
  });

  it("取消：关闭弹窗，不调用接口", async () => {
    await open({ myRole: "owner" });
    await fireEvent.press(screen.getByRole("button", { name: "修改群名" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("群名称")).toBeNull();
    expect(renameGroup).not.toHaveBeenCalled();
  });

  it("别人改了群名（conversation.updated）：群资料页实时显示新群名", async () => {
    await open();
    getConversation.mockResolvedValue(detail({ title: "改过的名字" }));
    await act(async () => useConversationsStore.getState().updated("g1"));
    expect(await screen.findByText("改过的名字")).toBeTruthy();
  });

  it("我的角色变化（被设为管理员）：改名入口实时出现", async () => {
    await open({ myRole: "member" });
    expect(screen.queryByRole("button", { name: "修改群名" })).toBeNull();
    getConversation.mockResolvedValue(detail({ myRole: "admin" }));
    await act(async () => useConversationsStore.getState().updated("g1"));
    expect(await screen.findByRole("button", { name: "修改群名" })).toBeTruthy();
  });
});

describe("成员实时变化", () => {
  it("有人入群（conversation.updated）：成员列表和成员数实时更新；禁言标记也随之更新", async () => {
    await open();
    const joined = [...MEMBERS.slice(0, 3), member("u-muted", "小张", { muted: false }), member("u-new", "新人")];
    getConversation.mockResolvedValue(detail({ memberCount: 5 }, joined));
    await act(async () => useConversationsStore.getState().updated("g1"));
    expect(await screen.findByText("新人")).toBeTruthy();
    expect(screen.getByText("5 名成员")).toBeTruthy();
    expect(screen.queryByText("已禁言")).toBeNull();
  });

  it("自己被移出群（conversation.removed）：不再显示成员和操作，提示被移出", async () => {
    await open();
    await act(async () => useConversationsStore.getState().removed("g1"));
    expect(screen.getByText("你已被移出该群聊，看不到群成员和之后的消息。")).toBeTruthy();
    expect(screen.queryByText("老王")).toBeNull();
    expect(screen.queryByRole("button", { name: "退出群聊" })).toBeNull();
    expect(screen.queryByRole("button", { name: "邀请好友入群" })).toBeNull();
    expect(screen.queryByRole("button", { name: "修改群名" })).toBeNull();
  });

  it("被移出的群不再请求成员", async () => {
    useConversationsStore.setState({ status: "ready", conversations: [summary({ canSend: false })], kickedIds: ["g1"] });
    await render(<GroupInfoScreen />);
    expect(screen.getByText("你已被移出该群聊，看不到群成员和之后的消息。")).toBeTruthy();
    expect(getConversation).not.toHaveBeenCalled();
  });
});

describe("补齐与重新入群", () => {
  it("会话列表刷新后成员数变了（错过了实时事件）：重新加载成员", async () => {
    await open();
    getConversation.mockResolvedValue(detail({ memberCount: 5 }, [...MEMBERS, member("u-new", "新人")]));
    await act(async () => useConversationsStore.setState({ conversations: [summary({ memberCount: 5 })] }));
    expect(await screen.findByText("新人")).toBeTruthy();
  });

  it("被移出后又被邀请回来：重新加载成员", async () => {
    await open();
    await act(async () => useConversationsStore.getState().removed("g1"));
    getConversation.mockResolvedValue(detail({}, [...MEMBERS.slice(0, 3), member("u-new", "新人")]));
    await act(async () => useConversationsStore.getState().added(summary()));
    expect(await screen.findByText("新人")).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出群聊" })).toBeTruthy();
  });
});

describe("邀请入口", () => {
  it("点“邀请”进入邀请页", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "邀请好友入群" }));
    expect(mockPush).toHaveBeenCalledWith("/group-invite/g1");
  });
});

describe("退出群聊", () => {
  it("普通成员：二次确认后以自己的 ID 调用移除接口，群从会话列表消失，回到标签页", async () => {
    await open({ myRole: "member" });
    removeGroupMember.mockResolvedValue(null);
    await fireEvent.press(screen.getByRole("button", { name: "退出群聊" }));
    expect(screen.getByText("退出后将不再收到这个群的消息，确定退出？")).toBeTruthy();
    expect(removeGroupMember).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("button", { name: "退出" }));
    await waitFor(() => expect(removeGroupMember).toHaveBeenCalledWith("g1", "me"));
    await waitFor(() => expect(mockDismissTo).toHaveBeenCalledWith("/(tabs)"));
    expect(useConversationsStore.getState().conversations).toEqual([]);
    expect(useConversationsStore.getState().kickedIds).toEqual([]);
  });

  it("二次确认里点取消：不退出", async () => {
    await open({ myRole: "member" });
    await fireEvent.press(screen.getByRole("button", { name: "退出群聊" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByText("退出后将不再收到这个群的消息，确定退出？")).toBeNull();
    expect(removeGroupMember).not.toHaveBeenCalled();
    expect(useConversationsStore.getState().conversations).toHaveLength(1);
  });

  it("群主：不弹确认也不请求，提示先转让群主", async () => {
    await open({ myRole: "owner" });
    await fireEvent.press(screen.getByRole("button", { name: "退出群聊" }));
    expect(screen.getByText("群主不能直接退出，请先在成员列表中转让群主")).toBeTruthy();
    expect(screen.queryByText("退出后将不再收到这个群的消息，确定退出？")).toBeNull();
    expect(removeGroupMember).not.toHaveBeenCalled();
    expect(mockDismissTo).not.toHaveBeenCalled();
  });

  it("接口失败（如 409000）：显示服务端的原因，群仍在列表中，不离开页面", async () => {
    await open({ myRole: "admin" });
    removeGroupMember.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "群主需要先转让群主"));
    await fireEvent.press(screen.getByRole("button", { name: "退出群聊" }));
    await fireEvent.press(screen.getByRole("button", { name: "退出" }));
    expect(await screen.findByText("群主需要先转让群主")).toBeTruthy();
    expect(mockDismissTo).not.toHaveBeenCalled();
    expect(useConversationsStore.getState().conversations).toHaveLength(1);
    // 失败后可以再次操作
    expect(screen.getByRole("button", { name: "退出群聊" }).props.accessibilityState?.disabled).toBeFalsy();
  });
});
