// 个人资料页（app/profile.tsx）与“我的”标签的组件测试：接口（api-client）、选图和裁剪用假的，store 用真的。
import { ApiError, type CurrentUser, ErrorCode, type ProfileInput } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import MeTab from "../../app/(tabs)/me";
import ProfileScreen from "../../app/profile";
import { defaultApiUrl, resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack, push: mockPush }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn() }));
jest.mock("expo-image-manipulator", () => {
  const image = { width: 800, height: 600, saveAsync: async () => ({ uri: "file:///avatar.webp" }) };
  return { ImageManipulator: { manipulate: () => ({ renderAsync: async () => image, crop: () => {}, resize: () => {} }) }, SaveFormat: { WEBP: "webp" } };
});
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  updateMe: jest.fn(),
  createUpload: jest.fn(),
  uploadToStorage: jest.fn(),
  login: jest.fn(),
  logout: jest.fn(),
}));

const updateMe = jest.mocked(api.updateMe);
const createUpload = jest.mocked(api.createUpload);
const uploadToStorage = jest.mocked(api.uploadToStorage);
const launchImageLibrary = jest.mocked(ImagePicker.launchImageLibraryAsync);
const launchCamera = jest.mocked(ImagePicker.launchCameraAsync);
const requestCameraPermission = jest.mocked(ImagePicker.requestCameraPermissionsAsync);
const setClipboard = jest.mocked(Clipboard.setStringAsync);

const ME: CurrentUser = { id: "me", username: "alice01", displayName: "Alice", email: "alice@example.com", avatarUrl: null };
const WITH_AVATAR: CurrentUser = { ...ME, avatarUrl: "/api/v1/avatars/old" };
const UPLOAD = { method: "PUT", url: "https://storage.test/put", headers: { "Content-Type": "image/webp" } };

/** 假的服务端资料：updateMe 改它，login 读它。 */
let server: CurrentUser;

async function open(user: CurrentUser = ME) {
  server = user;
  useAuthStore.setState({ status: "authenticated", user });
  return render(<ProfileScreen />);
}

const nickname = () => screen.getByLabelText("昵称");
const saveButton = () => screen.getByRole("button", { name: "保存" });
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
const flush = () => act(async () => {});
async function save() {
  await fireEvent.press(saveButton());
  await flush();
}
async function chooseAvatar(source: "从相册选择" | "拍照", entry = "上传头像") {
  await press(entry);
  await press(source);
  await flush();
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
  updateMe.mockReset().mockImplementation(async (input: ProfileInput) => {
    if (input.displayName) server = { ...server, displayName: input.displayName };
    if (input.avatarFileId !== undefined) server = { ...server, avatarUrl: input.avatarFileId && `/api/v1/avatars/${input.avatarFileId}` };
    return server;
  });
  createUpload.mockReset().mockResolvedValue({ fileId: "new", upload: UPLOAD, expiresAt: "2099-01-01T00:00:00Z" } as never);
  uploadToStorage.mockReset().mockResolvedValue(undefined);
  jest
    .mocked(api.login)
    .mockReset()
    .mockImplementation(async () => server);
  jest.mocked(api.logout).mockReset().mockResolvedValue(undefined);
  const asset = { canceled: false, assets: [{ uri: "file:///photo.jpg", mimeType: "image/jpeg" }] } as never;
  launchImageLibrary.mockReset().mockResolvedValue(asset);
  launchCamera.mockReset().mockResolvedValue(asset);
  requestCameraPermission.mockReset().mockResolvedValue({ granted: true } as never);
  setClipboard.mockReset().mockResolvedValue(true);
  (global as { fetch: unknown }).fetch = jest.fn(async () => ({ blob: async () => ({ size: 1234 }) }));
});

describe("显示", () => {
  it("显示头像、昵称、用户名、打码的邮箱；没改动时不能保存", async () => {
    await open();
    expect(screen.getByText("A")).toBeTruthy();
    expect(nickname().props.value).toBe("Alice");
    expect(screen.getByText("alice01")).toBeTruthy();
    expect(screen.getByText("a***e@example.com")).toBeTruthy();
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole("button", { name: "移除" })).toBeNull();
  });

  it.each([
    ["ab@example.com", "a***@example.com"],
    [null, "未绑定"],
  ])("邮箱 %s 显示为 %s", async (email, shown) => {
    await open({ ...ME, email });
    expect(screen.getByText(shown)).toBeTruthy();
  });

  it("服务端的相对头像地址拼上后端地址", async () => {
    await open(WITH_AVATAR);
    expect(screen.getByLabelText("Alice的头像").props.source).toEqual({ uri: `${defaultApiUrl}/api/v1/avatars/old` });
  });

  it("复制用户名；复制失败时提示", async () => {
    await open();
    await press("复制用户名");
    expect(setClipboard).toHaveBeenCalledWith("alice01");
    expect(screen.getByText("已复制")).toBeTruthy();

    setClipboard.mockRejectedValueOnce(new Error("denied"));
    await press("复制用户名");
    expect(screen.getByText("复制失败")).toBeTruthy();
  });

  it("返回上一页", async () => {
    await open();
    await press("返回");
    expect(mockBack).toHaveBeenCalled();
  });
});

describe("验收 1：修改昵称", () => {
  it("去掉首尾空白后只提交昵称，成功后“我的”标签显示新名字", async () => {
    await open();
    await fireEvent.changeText(nickname(), "  小爱  ");
    await save();
    expect(updateMe).toHaveBeenCalledWith({ displayName: "小爱" });
    expect(createUpload).not.toHaveBeenCalled();
    expect(screen.getByText("个人资料已保存")).toBeTruthy();
    expect(nickname().props.value).toBe("小爱");
    expect(saveButton()).toBeDisabled();

    await screen.unmount();
    await render(<MeTab />);
    expect(screen.getByText("小爱")).toBeTruthy();
  });

  it("超过 32 个字符不能保存；正好 32 个可以，表情符号算 1 个", async () => {
    await open();
    await fireEvent.changeText(nickname(), "字".repeat(33));
    expect(screen.getByText("33 / 32")).toBeTruthy();
    expect(saveButton()).toBeDisabled();
    await save();
    expect(updateMe).not.toHaveBeenCalled();

    await fireEvent.changeText(nickname(), "😀".repeat(32));
    expect(saveButton()).toBeEnabled();
  });

  it("只有空白时提示“请输入昵称”，不能保存", async () => {
    await open();
    await fireEvent.changeText(nickname(), "   ");
    expect(screen.getByText("请输入昵称")).toBeTruthy();
    expect(saveButton()).toBeDisabled();
  });

  it("服务端拒绝时显示原因，输入保留，可以再次保存", async () => {
    updateMe.mockRejectedValueOnce(new ApiError(422, ErrorCode.VALIDATION_FAILED, "参数错误", { fields: [{ msg: "昵称不能包含换行等控制字符" }] }));
    await open();
    await fireEvent.changeText(nickname(), "新名字");
    await save();
    expect(nickname().props.value).toBe("新名字");
    expect(saveButton()).toBeEnabled();
    expect(useAuthStore.getState().user?.displayName).toBe("Alice");
    expect(screen.getByRole("alert")).toHaveTextContent("昵称不能包含换行等控制字符");
  });
});

describe("验收 2、3：更换头像", () => {
  it.each([
    ["从相册选择", launchImageLibrary],
    ["拍照", launchCamera],
  ] as const)("%s：先本地预览，保存时上传裁好的图片并设置", async (source, launch) => {
    await open();
    await chooseAvatar(source);
    expect(launch).toHaveBeenCalled();
    expect(screen.getByLabelText("Alice的头像").props.source).toEqual({ uri: "file:///avatar.webp" });
    expect(createUpload).not.toHaveBeenCalled();

    await save();
    expect(global.fetch).toHaveBeenCalledWith("file:///avatar.webp");
    expect(createUpload).toHaveBeenCalledWith({ purpose: "avatar", fileName: "avatar.webp", contentType: "image/webp", size: 1234 });
    expect(uploadToStorage).toHaveBeenCalledWith(UPLOAD, { size: 1234 });
    expect(updateMe).toHaveBeenCalledWith({ avatarFileId: "new" });
    expect(screen.getByText("个人资料已保存")).toBeTruthy();

    await screen.unmount();
    await render(<MeTab />);
    expect(screen.getByLabelText("Alice的头像").props.source).toEqual({ uri: `${defaultApiUrl}/api/v1/avatars/new` });
  });

  it("昵称和头像一起改时只提交一次", async () => {
    await open();
    await fireEvent.changeText(nickname(), "小爱");
    await chooseAvatar("从相册选择");
    await save();
    expect(updateMe).toHaveBeenCalledTimes(1);
    expect(updateMe).toHaveBeenCalledWith({ displayName: "小爱", avatarFileId: "new" });
  });

  it("上传失败时提示，不修改资料，保留选好的图片", async () => {
    uploadToStorage.mockRejectedValueOnce(new api.StorageUploadError(403, ""));
    await open();
    await chooseAvatar("从相册选择");
    await save();
    expect(updateMe).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("无法连接服务器，请稍后重试");
    expect(screen.getByLabelText("Alice的头像").props.source).toEqual({ uri: "file:///avatar.webp" });
    expect(saveButton()).toBeEnabled();
  });

  it("不支持的图片给出提示，头像不变", async () => {
    launchImageLibrary.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///a.gif", mimeType: "image/gif" }] } as never);
    await open();
    await chooseAvatar("从相册选择");
    expect(screen.getByText("头像只支持 JPEG、PNG、WebP 图片")).toBeTruthy();
    expect(saveButton()).toBeDisabled();
  });

  it("没有相机权限时提示去系统设置开启", async () => {
    requestCameraPermission.mockResolvedValue({ granted: false } as never);
    await open();
    await chooseAvatar("拍照");
    expect(screen.getByText("没有相机权限，请在系统设置中开启后重试")).toBeTruthy();
    expect(screen.getByRole("button", { name: "去系统设置" })).toBeTruthy();
    expect(launchCamera).not.toHaveBeenCalled();
  });
});

describe("验收 4：删除头像", () => {
  it("移除后预览首字母头像，保存时传 null，“我的”标签显示首字母", async () => {
    await open(WITH_AVATAR);
    await press("移除");
    expect(screen.queryByLabelText("Alice的头像")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();
    await save();
    expect(updateMe).toHaveBeenCalledWith({ avatarFileId: null });
    expect(createUpload).not.toHaveBeenCalled();

    await screen.unmount();
    await render(<MeTab />);
    expect(screen.queryByLabelText("Alice的头像")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();
  });

  it("还没保存的新头像移除后回到没有改动", async () => {
    await open();
    await chooseAvatar("从相册选择");
    await press("移除");
    expect(saveButton()).toBeDisabled();
  });
});

describe("验收 5：重新登录后仍是修改后的资料", () => {
  it("退出再登录，显示服务端保存的昵称和头像", async () => {
    await open();
    await fireEvent.changeText(nickname(), "小爱");
    await chooseAvatar("从相册选择");
    await save();
    await screen.unmount();

    await act(() => useAuthStore.getState().logout());
    expect(useAuthStore.getState().user).toBeNull();
    await act(() => useAuthStore.getState().login("alice01", "secret", undefined));
    await render(<ProfileScreen />);
    expect(nickname().props.value).toBe("小爱");
    expect(screen.getByLabelText("小爱的头像").props.source).toEqual({ uri: `${defaultApiUrl}/api/v1/avatars/new` });
  });
});

describe("“我的”标签入口", () => {
  it("点“个人资料”进入个人资料页", async () => {
    useAuthStore.setState({ status: "authenticated", user: ME });
    await render(<MeTab />);
    await press("个人资料");
    expect(mockPush).toHaveBeenCalledWith("/profile");
  });

  it("退出登录先确认：取消不退出，确认后退出", async () => {
    useAuthStore.setState({ status: "authenticated", user: ME });
    await render(<MeTab />);

    await press("退出登录");
    await press("取消");
    expect(screen.queryByText("确定要退出登录吗？")).toBeNull();
    expect(useAuthStore.getState().status).toBe("authenticated");

    await press("退出登录");
    await press("退出");
    await flush();
    expect(useAuthStore.getState().status).toBe("anonymous");
  });
});
