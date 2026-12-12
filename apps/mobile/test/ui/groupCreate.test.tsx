// 发起群聊页（app/group-create.tsx）：选好友、群名规则、提交参数、字段错误、进入新群的聊天页。
import { ApiError, ErrorCode, type ConversationDetail, type Friend } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import GroupCreateScreen from "../../app/group-create";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";

const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, back: mockBack }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), listFriends: jest.fn(), pendingRequestCount: jest.fn(), createGroup: jest.fn() }));

const listFriends = jest.mocked(api.listFriends);
const createGroup = jest.mocked(api.createGroup);

const friend = (id: string, displayName: string, username = id): Friend => ({ id, username, displayName, avatarUrl: null, isBot: false, friendSince: "2026-01-01T00:00:00Z", online: false });
const FRIENDS = [friend("u1", "Alice", "alice"), friend("u2", "Bob", "bob"), friend("u3", "Carol", "carol")];
const created = (title: string, memberCount: number) =>
  ({
    id: "g1",
    type: "group",
    title,
    peer: null,
    memberCount,
    lastSeq: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-02-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "owner",
    mentionedMe: false,
    creatorId: "me",
    members: [],
  }) as unknown as ConversationDetail;

const submitButton = () => screen.getByRole("button", { name: "创建群聊" });

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  listFriends.mockReset().mockResolvedValue(FRIENDS);
  jest.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  createGroup.mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: "me", displayName: "我" } as never });
});

describe("选择成员", () => {
  it("列出全部好友，点一下选中、再点取消，底部显示共几人", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByText("可以不选好友，只建一个人的群，以后再聊")).toBeTruthy();

    await fireEvent.press(screen.getByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Bob" }));
    expect(screen.getByRole("checkbox", { name: "Alice", checked: true })).toBeTruthy();
    expect(screen.getByText("群聊共 3 人，你是群主")).toBeTruthy();
    expect(screen.getByText("完成（2）")).toBeTruthy();

    await fireEvent.press(screen.getByRole("checkbox", { name: "Alice" }));
    expect(screen.getByText("群聊共 2 人，你是群主")).toBeTruthy();
  });

  it("可以按昵称或用户名搜索；搜不到时提示；清空关键词后恢复", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "BO");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Bob" })).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "carol");
    expect(screen.getByRole("checkbox", { name: "Carol" })).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "没有这个人");
    expect(screen.getByText("没有找到“没有这个人”")).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "");
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  });

  it("搜索后选中的人在清空搜索后仍保持选中", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "bob");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Bob" }));
    await fireEvent.changeText(screen.getByLabelText("搜索好友"), "");
    expect(screen.getByRole("checkbox", { name: "Bob", checked: true })).toBeTruthy();
  });

  it("好友加载失败：显示原因，不误报“还没有好友”，可以重试", async () => {
    listFriends.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了"));
    await render(<GroupCreateScreen />);
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    expect(screen.getByText("好友加载失败")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("checkbox", { name: "Alice" })).toBeTruthy();
    expect(screen.queryByText("服务器开小差了")).toBeNull();
  });

  it("没有好友时显示空状态", async () => {
    listFriends.mockResolvedValue([]);
    await render(<GroupCreateScreen />);
    expect(await screen.findByText("还没有好友，可以只建一个人的群，或先去添加好友")).toBeTruthy();
  });
});

describe("群名", () => {
  it("好友按首字母分组显示", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    // 每个字母出现两次：分组标题和头像上的首字
    for (const letter of ["A", "B", "C"]) expect(screen.getAllByText(letter)).toHaveLength(2);
  });

  it("选中的好友头像出现在搜索框旁，点它取消选择", async () => {
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消选择 Alice" }));
    expect(screen.queryByRole("button", { name: "取消选择 Alice" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Alice", checked: false })).toBeTruthy();
  });

  it("没填群名：输入框提示按成员名生成的默认群名；超过 3 人加“等”", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    expect(screen.getByPlaceholderText("请输入群名称")).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Alice" }));
    expect(screen.getByPlaceholderText("我、Alice")).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Bob" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Carol" }));
    expect(screen.getByPlaceholderText("我、Alice、Bob等")).toBeTruthy();
  });

  it("既没选好友也没填群名：不能创建；填了群名后可以（只建一个人的群）", async () => {
    await render(<GroupCreateScreen />);
    await screen.findByRole("checkbox", { name: "Alice" });
    expect(submitButton().props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("群名称"), "自己的群");
    expect(submitButton().props.accessibilityState.disabled).toBe(false);
  });

  it("群名最多 32 个字", async () => {
    await render(<GroupCreateScreen />);
    expect(screen.getByLabelText("群名称").props.maxLength).toBe(32);
  });
});

describe("创建", () => {
  it("选 2 个好友建 3 人群：用默认群名和所选好友调用 createGroup，成功后进入新群的聊天页", async () => {
    createGroup.mockResolvedValue(created("我、Alice、Bob", 3));
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Bob" }));
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/chat/g1"));
    expect(createGroup).toHaveBeenCalledWith("我、Alice、Bob", ["u1", "u2"]);
    // 新群已加入会话列表
    expect(useConversationsStore.getState().conversations.map(c => c.id)).toEqual(["g1"]);
  });

  it("填了群名：用填写的群名（去首尾空白）", async () => {
    createGroup.mockResolvedValue(created("项目组", 2));
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.changeText(screen.getByLabelText("群名称"), "  项目组 ");
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));
    await waitFor(() => expect(createGroup).toHaveBeenCalledWith("项目组", ["u1"]));
  });

  it("422000：群名的错误显示在群名下，好友的错误带上好友名字；不跳转", async () => {
    createGroup.mockRejectedValue(
      new ApiError(422, ErrorCode.VALIDATION_FAILED, "参数错误", {
        fields: [
          { field: "title", msg: "群名不合法" },
          { field: "memberIds.0", msg: "不是你的好友" },
        ],
      }),
    );
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));
    expect(await screen.findByText("群名不合法")).toBeTruthy();
    expect(screen.getByText("Alice 不是你的好友")).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
    // 失败后按钮恢复，可以改后重试
    expect(submitButton().props.accessibilityState.disabled).toBe(false);
  });

  it("其他错误：显示服务端提示，保留已选的好友", async () => {
    createGroup.mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "无权创建群聊"));
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));
    expect(await screen.findByText("无权创建群聊")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Alice", checked: true })).toBeTruthy();
  });

  it("提交中不能重复提交", async () => {
    let finish!: (value: ConversationDetail) => void;
    createGroup.mockReturnValue(new Promise(resolve => (finish = resolve)));
    await render(<GroupCreateScreen />);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Alice" }));
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));
    await fireEvent.press(screen.getByRole("button", { name: "创建群聊" }));
    expect(createGroup).toHaveBeenCalledTimes(1);
    finish(created("我、Alice", 2));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
  });

  it("取消按钮回到上一页", async () => {
    await render(<GroupCreateScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(mockBack).toHaveBeenCalled();
  });
});

it("好友列表来自好友 store（不重复请求时直接用已有数据）", async () => {
  useFriendsStore.setState({ status: "ready", friends: FRIENDS });
  await render(<GroupCreateScreen />);
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);
});
