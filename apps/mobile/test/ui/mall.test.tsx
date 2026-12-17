// 商城页（app/mall.tsx）与“我的”里的入口：WebView 和签票接口用假的，宿主页发来的消息由测试模拟。
import * as api from "@im-mall/api-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import * as SecureStore from "expo-secure-store";
import { BackHandler, Linking } from "react-native";
import type { WebViewMessageEvent, WebViewProps } from "react-native-webview";
import MeTab from "../../app/(tabs)/me";
import MallScreen from "../../app/mall";
import { backScript, deliverScript } from "../../src/mall";
import { useAuthStore } from "../../src/stores/auth";

const MALL = "http://127.0.0.1:3000";

let mockMallUrl: string | null = null;
/** 最近一次渲染的 WebView：属性和注入脚本的记录。 */
let mockWebView: { props: WebViewProps; instance: { injectJavaScript: jest.Mock } } | null = null;

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: mockBack, push: mockPush, navigate: mockNavigate }) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: jest.fn(), deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// 用 defineProperty 而不是对象展开里的 getter：babel 展开时会把 getter 提前求值。
jest.mock("../../src/platform", () => Object.defineProperty({ ...jest.requireActual("../../src/platform") }, "mallUrl", { get: () => mockMallUrl }));
jest.mock("react-native-webview", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    WebView: React.forwardRef((props: WebViewProps, ref: unknown) => {
      const [instance] = React.useState(() => ({ injectJavaScript: jest.fn() }));
      React.useImperativeHandle(ref, () => instance);
      mockWebView = { props, instance };
      return <View testID="webview" />;
    }),
  };
});
jest.mock("@im-mall/api-client", () => ({ ...jest.requireActual("@im-mall/api-client"), createMallSsoTicket: jest.fn() }));

const createTicket = jest.mocked(api.createMallSsoTicket);
const fetchMock = jest.fn();
let pressHardwareBack: () => void;

const webView = () => mockWebView!;
const source = () => webView().props.source as { html: string; baseUrl: string };
const injected = () => webView().instance.injectJavaScript.mock.calls.map(call => call[0]);
async function receive(message: object) {
  await act(async () => webView().props.onMessage?.({ nativeEvent: { data: JSON.stringify(message) } } as WebViewMessageEvent));
}
const advance = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
const loading = () => screen.queryByLabelText("商城加载中");

async function open() {
  await render(<MallScreen />);
  await act(async () => {});
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockMallUrl = MALL;
  mockWebView = null;
  createTicket.mockResolvedValue({ ticket: "t-secret", expiresIn: 60 });
  fetchMock.mockReset().mockResolvedValue({ ok: true });
  global.fetch = fetchMock;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    pressHardwareBack = () => void handler({} as Parameters<typeof handler>[0]);
    return { remove: () => {} };
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("“我的”里有商城入口", async () => {
  useAuthStore.setState({ status: "authenticated", user: { id: "me", username: "alice01", displayName: "Alice", email: null, avatarUrl: null } });
  await render(<MeTab />);
  await press("商城");
  expect(mockPush).toHaveBeenCalledWith("/mall");
});

describe("SSO 免登录", () => {
  it("宿主页与商城同源；握手页 ready 后用它的 nonce 签票并交回", async () => {
    await open();
    expect(source().baseUrl).toBe(`${MALL}/`);
    expect(source().html).toContain(`${MALL}/auth/im-sso`);
    expect(loading()).toBeTruthy();

    await receive({ type: "host:load" });
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });

    expect(loading()).toBeNull();
    expect(createTicket.mock.calls).toEqual([["nonce-1"]]);
    expect(injected()).toEqual([deliverScript(MALL, { type: "im-mall:ticket", ticket: "t-secret", nonce: "nonce-1" })]);
  });

  it("同一个 nonce 只签一张票，新的 nonce 重新签", async () => {
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    await receive({ type: "im-mall:ready", nonce: "nonce-2" });
    expect(createTicket.mock.calls).toEqual([["nonce-1"], ["nonce-2"]]);
  });

  it("签票失败时告诉握手页 SSO 不可用", async () => {
    createTicket.mockRejectedValue(new Error("503"));
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    expect(injected()).toEqual([deliverScript(MALL, { type: "im-mall:sso-unavailable" })]);
  });

  it("商城账号停用时提示，登录成功后清除提示", async () => {
    await open();
    await receive({ type: "im-mall:sso-failed", reason: "account_disabled" });
    expect(screen.getByText("商城账号已停用，无法单点登录")).toBeTruthy();
    await receive({ type: "im-mall:signed-in" });
    expect(screen.queryByText("商城账号已停用，无法单点登录")).toBeNull();
  });

  it("账号未同步时提示，其他原因不提示", async () => {
    await open();
    await receive({ type: "im-mall:sso-failed", reason: "exchange_failed" });
    expect(screen.queryByRole("alert")).toBeNull();
    await receive({ type: "im-mall:sso-failed", reason: "user_not_synced" });
    expect(screen.getByText("账号尚未同步到商城，请稍后重试")).toBeTruthy();
  });

  it("顶栏显示登录状态：登录中、已登录；签票失败时显示游客提示，点“重试”重新签票", async () => {
    useAuthStore.setState({ status: "authenticated", user: { id: "me", username: "alice01", displayName: "Alice", email: null, avatarUrl: null } });
    createTicket.mockRejectedValueOnce(new Error("503"));
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    expect(screen.getByText("游客浏览")).toBeTruthy();
    expect(screen.getByText("没有自动登录商城，当前以游客身份浏览")).toBeTruthy();

    await press("重试登录");
    expect(createTicket.mock.calls).toEqual([["nonce-1"], ["nonce-1"]]);
    expect(screen.getByText("正在登录商城…")).toBeTruthy();
    expect(screen.queryByText("没有自动登录商城，当前以游客身份浏览")).toBeNull();

    await receive({ type: "im-mall:signed-in" });
    expect(screen.getByText("已登录 · Alice")).toBeTruthy();
  });

  it("票据不写进 URL、存储或日志", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(level => jest.spyOn(console, level));
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    await receive({ type: "im-mall:signed-in" });

    const outside = [
      source(),
      fetchMock.mock.calls,
      mockPush.mock.calls,
      jest.mocked(AsyncStorage.setItem).mock.calls,
      jest.mocked(SecureStore.setItemAsync).mock.calls,
      logs.flatMap(spy => spy.mock.calls),
    ];
    expect(JSON.stringify(outside)).not.toContain("t-secret");
  });
});

it("没有配置商城地址时显示“商城尚未配置”", async () => {
  mockMallUrl = null;
  await open();
  expect(screen.getByText("商城尚未配置")).toBeTruthy();
  expect(screen.queryByTestId("webview")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  await press("返回");
  expect(mockBack).toHaveBeenCalled();
  await press("回到消息");
  expect(mockNavigate).toHaveBeenCalledWith("/");
});

describe("更多菜单", () => {
  it("重新加载、在浏览器中打开、复制链接", async () => {
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue();
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    const first = webView().instance;

    await press("更多");
    await press("在浏览器中打开");
    expect(openURL).toHaveBeenCalledWith(MALL);

    await press("更多");
    await press("复制链接");
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(MALL);
    expect(screen.getByText("已复制商城链接")).toBeTruthy();

    await press("更多");
    await press("重新加载");
    expect(webView().instance).not.toBe(first);
    expect(loading()).toBeTruthy();
  });
});

describe("加载失败与重试", () => {
  it("连不上时显示“无法连接到商城”，商城启动后点重试能打开", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await open();
    expect(fetchMock.mock.calls[0][0]).toBe(`${MALL}/favicon.ico`);
    expect(screen.getByText("无法连接到商城")).toBeTruthy();
    const first = webView().instance;

    await press("重新加载");
    expect(screen.queryByText("无法连接到商城")).toBeNull();
    expect(loading()).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(webView().instance).not.toBe(first); // WebView 重新创建，宿主页重新加载

    await receive({ type: "host:load" });
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    await advance(20_000);
    expect(loading()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("15 秒还没有 load 时显示超时", async () => {
    await open();
    await advance(14_999);
    expect(loading()).toBeTruthy();
    await advance(1);
    expect(screen.getByText("商城加载超时")).toBeTruthy();
  });

  it("load 后 6 秒没有握手时显示页面没有正常打开", async () => {
    await open();
    await receive({ type: "host:load" });
    await advance(6_000);
    expect(screen.getByText("商城页面没有正常打开")).toBeTruthy();
  });

  it("探测超过 8 秒按无法连接处理", async () => {
    fetchMock.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))));
    await open();
    await advance(8_000);
    expect(screen.getByText("无法连接到商城")).toBeTruthy();
  });

  it("顶层页面加载失败时显示无法连接", async () => {
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    await act(async () => webView().props.onError?.({} as Parameters<NonNullable<WebViewProps["onError"]>>[0]));
    expect(screen.getByText("无法连接到商城")).toBeTruthy();
  });
});

describe("返回", () => {
  it("商城打开后由宿主页决定后退还是退出", async () => {
    await open();
    await receive({ type: "im-mall:ready", nonce: "nonce-1" });
    webView().instance.injectJavaScript.mockClear();

    await press("返回");
    await act(async () => pressHardwareBack());
    expect(injected()).toEqual([backScript, backScript]);
    expect(mockBack).not.toHaveBeenCalled();

    await receive({ type: "host:exit" });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("还没打开时直接退出商城页", async () => {
    await open();
    await act(async () => pressHardwareBack());
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
