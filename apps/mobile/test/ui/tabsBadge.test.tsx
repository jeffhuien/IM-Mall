// 底部标签的角标：“联系人”显示待处理好友申请数，“我的”显示通知未读数。
import { act, render } from "@testing-library/react-native";
import TabsLayout from "../../app/(tabs)/_layout";
import { resetAllStores } from "../../src/platform";
import { useFriendsStore } from "../../src/stores/friends";
import { useNotificationsStore } from "../../src/stores/notifications";

// 只记录每个标签收到的 options，不渲染真实的导航。
const mockOptions: Record<string, { tabBarBadge?: string | number }> = {};
jest.mock("expo-router", () => ({
  Tabs: Object.assign(({ children }: { children: unknown }) => children, {
    Screen: ({ name, options }: { name: string; options: { tabBarBadge?: string | number } }) => {
      mockOptions[name] = options;
      return null;
    },
  }),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// 标签栏高度要加上安全区，测试里没有 SafeAreaProvider。
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
// 不建立真实连接。
jest.mock("../../src/stores/socket", () => ({ useSocketStore: { getState: () => ({ connect: jest.fn(), appStateChanged: jest.fn() }) } }));

beforeEach(() => resetAllStores());

describe("“联系人”标签角标", () => {
  it("没有待处理申请不显示；收到申请后实时显示数量，超过 99 显示 99+", async () => {
    await render(<TabsLayout />);
    expect(mockOptions.contacts?.tabBarBadge).toBeUndefined();

    await act(async () => useFriendsStore.getState().requestReceived());
    expect(mockOptions.contacts?.tabBarBadge).toBe(1);

    await act(async () => useFriendsStore.setState({ pendingReceived: 120 }));
    expect(mockOptions.contacts?.tabBarBadge).toBe("99+");
  });
});

describe("“我的”标签角标", () => {
  it("收到通知后实时显示未读数，读完消失，超过 99 显示 99+；通知未启用时不显示", async () => {
    useNotificationsStore.setState({ enabled: true });
    await render(<TabsLayout />);
    expect(mockOptions.me?.tabBarBadge).toBeUndefined();

    await act(async () => useNotificationsStore.getState().received({ id: "n1" } as never, 1));
    expect(mockOptions.me?.tabBarBadge).toBe(1);
    await act(async () => useNotificationsStore.getState().readElsewhere(["n1"], 0));
    expect(mockOptions.me?.tabBarBadge).toBeUndefined();
    await act(async () => useNotificationsStore.setState({ unreadCount: 120 }));
    expect(mockOptions.me?.tabBarBadge).toBe("99+");

    await act(async () => useNotificationsStore.setState({ enabled: false }));
    expect(mockOptions.me?.tabBarBadge).toBeUndefined();
  });
});
