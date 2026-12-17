// 打开应用：用真实的页面目录和路由，看启动后直接落在哪一页。
import * as api from "@im-mall/api-client";
import { act, screen, waitFor } from "@testing-library/react-native";
import { StatusBar } from "react-native";
import { renderRouter } from "expo-router/testing-library";
import { resetAllStores, tokenStorage, userCache } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";
import { useSocketStore } from "../../src/stores/socket";

const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSecure.set(key, value),
  deleteItemAsync: async (key: string) => void mockSecure.delete(key),
}));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// 网络很慢：下面这几个请求一直没有返回。函数声明会提升，jest.mock 的工厂里可以调用。
function mockSlow() {
  return jest.fn(() => new Promise<never>(() => {}));
}
jest.mock("@im-mall/api-client", () => {
  return {
    ...jest.requireActual("@im-mall/api-client"),
    setupApi: jest.fn(),
    getMe: mockSlow(),
    restore: mockSlow(),
    listConversations: mockSlow(),
    listDemoAccounts: mockSlow(),
    createCaptcha: mockSlow(),
  };
});
// 实时连接不真的建立，只保留“正在连接”的状态。
jest.mock("socket.io-client", () => ({ io: () => ({ on: jest.fn(), connect: jest.fn(), disconnect: jest.fn(), removeAllListeners: jest.fn() }) }));

const ALICE = { id: "u-alice", username: "alice", displayName: "Alice", email: null, avatarUrl: null };

beforeEach(() => {
  mockSecure.clear();
  resetAllStores();
  useAuthStore.setState({ status: "restoring", user: null });
});
afterEach(async () => {
  await act(async () => useSocketStore.getState().disconnect());
});

const open = async () => {
  await renderRouter("./app");
  await act(async () => {});
};

it("没登录过：直接是登录页，不发恢复登录的请求", async () => {
  await open();

  expect(screen).toHavePathname("/login");
  expect(api.restore).not.toHaveBeenCalled();
  expect(api.getMe).not.toHaveBeenCalled();
});

it("登录过：网络没返回也直接进会话列表，加载提示在标题旁", async () => {
  await tokenStorage.save("refresh");
  await userCache.save(ALICE);

  await open();

  expect(screen).toHavePathname("/");
  expect(screen.getByRole("button", { name: "新建" })).toBeTruthy();
  expect(screen.getByText("收取中")).toBeTruthy();
});

it("状态栏用深色文字和图标：页面都是浅色底，白字会看不见", async () => {
  await open();

  // React Native 在一帧结束时才把状态栏样式合并生效。
  await waitFor(() => expect((StatusBar as unknown as { _currentValues?: { barStyle?: { value?: string } } })._currentValues?.barStyle?.value).toBe("dark-content"));
});
