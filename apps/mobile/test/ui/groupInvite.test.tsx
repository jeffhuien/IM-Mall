// 邀请好友入群页（app/group-invite/[conversationId].tsx）：只列不在群里的好友（和 AI 助手），多选后调用 addGroupMembers。
import { ApiError, ErrorCode, type ConversationDetail, type ConversationMember, type Friend } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import GroupInviteScreen from "../../app/group-invite/[conversationId]";
import { resetAllStores } from "../../src/platform";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";

const mockBack = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack }), useLocalSearchParams: () => ({ conversationId: "g1" }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listFriends: jest.fn(),
  pendingRequestCount: jest.fn(),
  getConversation: jest.fn(),
  addGroupMembers: jest.fn(),
}));

const listFriends = jest.mocked(api.listFriends);
const getConversation = jest.mocked(api.getConversation);
const addGroupMembers = jest.mocked(api.addGroupMembers);

const friend = (id: string, displayName: string): Friend => ({ id, username: id, displayName, avatarUrl: null, isBot: false, friendSince: "2026-01-01T00:00:00Z", online: false });
const detail = (memberIds: string[]) =>
  ({ id: "g1", type: "group", title: "项目组", lastSeq: 0, createdAt: "2026-01-01T00:00:00Z", members: memberIds.map(id => ({ id }) as ConversationMember) }) as ConversationDetail;

const inviteButton = () => screen.getByRole("button", { name: "邀请" });

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listFriends.mockReset().mockResolvedValue([friend("alice", "Alice"), friend("bob", "Bob"), friend("carol", "Carol")]);
  jest.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  getConversation.mockReset().mockResolvedValue(detail(["me", "alice"]));
  addGroupMembers.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
});

describe("候选人", () => {
  it("只列出还不在群里的好友", async () => {
    await render(<GroupInviteScreen />);
    await screen.findByRole("checkbox", { name: "Bob" });
    expect(screen.getByRole("checkbox", { name: "Carol" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Alice" })).toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("好友都已在群里：提示", async () => {
    getConversation.mockResolvedValue(detail(["me", "alice", "bob", "carol"]));
    await render(<GroupInviteScreen />);
    expect(await screen.findByText("好友都已在群里")).toBeTruthy();
  });

  it("AI 助手启用且不在群里时排在第一个；已在群里时不出现", async () => {
    useAiStore.setState({ assistantId: "ai" });
    await render(<GroupInviteScreen />);
    await screen.findByRole("checkbox", { name: "Bob" });
    expect(screen.getAllByRole("checkbox")[0]!.props.accessibilityLabel).toBe("AI 助手");

    getConversation.mockResolvedValue(detail(["me", "ai"]));
    await screen.unmount();
    await render(<GroupInviteScreen />);
    await screen.findByRole("checkbox", { name: "Bob" });
    expect(screen.queryByRole("checkbox", { name: "AI 助手" })).toBeNull();
  });

  it("可以搜索", async () => {
    await render(<GroupInviteScreen />);
    await screen.findByRole("checkbox", { name: "Bob" });
    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "car");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Carol" })).toBeTruthy();
  });

  it("成员加载失败：显示原因，可以重试", async () => {
    getConversation.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了"));
    await render(<GroupInviteScreen />);
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("checkbox", { name: "Bob" })).toBeTruthy();
  });
});

it("好友加载失败：显示原因而不是“好友都已在群里”", async () => {
  listFriends.mockRejectedValue(new ApiError(500, ErrorCode.INTERNAL_ERROR, "好友接口出错"));
  await render(<GroupInviteScreen />);
  expect(await screen.findByText("好友接口出错")).toBeTruthy();
  expect(screen.queryByText("好友都已在群里")).toBeNull();
});

describe("邀请", () => {
  it("没选人时不能邀请；多选后用所选 ID 调用 addGroupMembers，成功后返回群资料页", async () => {
    addGroupMembers.mockResolvedValue([]);
    await render(<GroupInviteScreen />);
    await screen.findByRole("checkbox", { name: "Bob" });
    expect(inviteButton().props.accessibilityState.disabled).toBe(true);

    await fireEvent.press(screen.getByRole("checkbox", { name: "Bob" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Carol" }));
    expect(screen.getByText("邀请（2 人）")).toBeTruthy();
    await fireEvent.press(inviteButton());

    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(addGroupMembers).toHaveBeenCalledWith("g1", ["bob", "carol"]);
  });

  it("422000：字段错误换成好友的名字，停在本页", async () => {
    addGroupMembers.mockRejectedValue(new ApiError(422, ErrorCode.VALIDATION_FAILED, "参数错误", { fields: [{ field: "userIds.0", msg: "不是你的好友" }] }));
    await render(<GroupInviteScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Bob" }));
    await fireEvent.press(inviteButton());
    expect(await screen.findByText("Bob 不是你的好友")).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(inviteButton().props.accessibilityState.disabled).toBe(false);
  });
});
