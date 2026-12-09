// 底部标签的角标：“联系人”显示待处理好友申请数。
import { act, render } from "@testing-library/react-native";
import TabsLayout from "../../app/(tabs)/_layout";
import { resetAllStores } from "../../src/platform";
import { useFriendsStore } from "../../src/stores/friends";

// 只记录每个标签收到的 options，不渲染真实的导航。
const mockOptions: Record<string, { tabBarBadge?: string | number }> = {};
jest.mock("expo-router", () => {
  const Tabs = ({ children }: { children: unknown }) => children;
  Tabs.Screen = ({ name, options }: { name: string; options: { tabBarBadge?: string | number } }) => {
    mockOptions[name] = options;
    return null;
  };
  return { Tabs };
});
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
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
