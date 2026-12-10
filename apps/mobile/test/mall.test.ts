// 商城宿主页和注入脚本（src/mall.ts）：在假的页面环境里实际执行它们。
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backScript, deliverScript, mallHostHtml } from "../src/mall";

vi.mock("expo-secure-store", () => ({}));

const MALL = "http://127.0.0.1:3000";

type Listener = (event: object) => void;

/** 载入宿主页，返回 iframe、发给 React Native 的消息，以及模拟收到 postMessage 的函数。 */
function openHost() {
  const sent: unknown[] = [];
  const frame: { src?: string; onload?: () => void; contentWindow: object } = { contentWindow: {} };
  let listener: Listener | undefined;
  const window = {
    ReactNativeWebView: { postMessage: (data: string) => sent.push(JSON.parse(data)) },
    addEventListener: (_type: string, handler: Listener) => {
      listener = handler;
    },
  };
  const script = /<script>([\s\S]*)<\/script>/.exec(mallHostHtml(MALL))?.[1] ?? "";
  runInNewContext(script, { window, document: { getElementById: () => frame } });
  const receive = (data: unknown, origin = MALL, source: object = frame.contentWindow) => listener?.({ data, origin, source });
  return { frame, sent, receive };
}

describe("商城宿主页", () => {
  it("用 iframe 打开商城的握手页，并转发握手消息和 load", () => {
    const { frame, sent, receive } = openHost();
    expect(frame.src).toBe(`${MALL}/auth/im-sso`);

    frame.onload?.();
    receive({ type: "im-mall:ready", nonce: "n1" });
    receive({ type: "im-mall:signed-in" });
    receive({ type: "im-mall:sso-failed", reason: "account_disabled" });

    expect(sent).toEqual([{ type: "host:load" }, { type: "im-mall:ready", nonce: "n1" }, { type: "im-mall:signed-in" }, { type: "im-mall:sso-failed", reason: "account_disabled" }]);
  });

  it("忽略其他来源、其他窗口和无关的消息", () => {
    const { sent, receive } = openHost();
    receive({ type: "im-mall:ready", nonce: "n1" }, "https://evil.example");
    receive({ type: "im-mall:ready", nonce: "n1" }, MALL, {});
    receive({ type: "host:exit" });
    receive(null);
    expect(sent).toEqual([]);
  });
});

function deliver(topOrigin: string) {
  const postMessage = vi.fn();
  const script = deliverScript(MALL, { type: "im-mall:ticket", ticket: "t-secret", nonce: "n1" });
  runInNewContext(script, { location: { origin: topOrigin }, document: { getElementById: () => ({ contentWindow: { postMessage } }) } });
  return postMessage;
}

describe("把票据交给握手页", () => {
  it("只发给商城来源", () => {
    expect(deliver(MALL).mock.calls).toEqual([[{ type: "im-mall:ticket", ticket: "t-secret", nonce: "n1" }, MALL]]);
  });

  it("顶层页面已经不是商城时不发送", () => {
    expect(deliver("https://evil.example")).not.toHaveBeenCalled();
  });
});

function run(frame: object | null, historyLength = 1) {
  const exits: unknown[] = [];
  const history = { length: historyLength, back: vi.fn() };
  runInNewContext(backScript, {
    window: { ReactNativeWebView: { postMessage: (data: string) => exits.push(JSON.parse(data)) } },
    document: { getElementById: () => frame },
    history,
  });
  return { exits, history };
}

describe("返回脚本", () => {
  it("商城里能后退时后退，不退出", () => {
    const navigation = { canGoBack: true, back: vi.fn() };
    const { exits } = run({ contentWindow: { navigation } });
    expect(navigation.back).toHaveBeenCalled();
    expect(exits).toEqual([]);
  });

  it("商城里不能后退时退出商城页", () => {
    const navigation = { canGoBack: false, back: vi.fn() };
    const { exits, history } = run({ contentWindow: { navigation } }, 3);
    expect(navigation.back).not.toHaveBeenCalled();
    expect(history.back).not.toHaveBeenCalled();
    expect(exits).toEqual([{ type: "host:exit" }]);
  });

  it("读不到 iframe 时按整个 WebView 的历史处理", () => {
    expect(run(null, 2).history.back).toHaveBeenCalled();
    expect(run(null, 1).exits).toEqual([{ type: "host:exit" }]);
  });
});

async function mallUrlFor(value: string) {
  vi.stubEnv("EXPO_PUBLIC_MALL_URL", value);
  vi.resetModules();
  return (await import("../src/platform")).mallUrl;
}

describe("商城地址", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("没有设置时为 null，设置时去掉末尾斜杠", async () => {
    expect(await mallUrlFor("")).toBeNull();
    expect(await mallUrlFor("  ")).toBeNull();
    expect(await mallUrlFor(`${MALL}/`)).toBe(MALL);
  });
});
