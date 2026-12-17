// 登录页、注册页：校验与错误提示、演示账号填入、发送邮箱验证码。图形验证码在测试（开发构建）里不要求填写。
import * as api from "@im-mall/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import LoginScreen from "../../app/login";
import RegisterScreen from "../../app/register";
import { resetAllStores } from "../../src/platform";
import { useAuthStore } from "../../src/stores/auth";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listDemoAccounts: jest.fn(),
  createCaptcha: jest.fn(),
  login: jest.fn(),
  sendEmailCode: jest.fn(),
}));

const login = jest.mocked(api.login);
const sendEmailCode = jest.mocked(api.sendEmailCode);

beforeEach(() => {
  resetAllStores();
  jest.clearAllMocks();
  jest.mocked(api.createCaptcha).mockResolvedValue({ id: "c1", image: "data:image/png;base64,AAAA", expiresIn: 120 });
  jest.mocked(api.listDemoAccounts).mockResolvedValue({ password: "im-mall-demo", rows: [{ username: "alice", displayName: "Alice" }] } as never);
});

describe("登录页", () => {
  it("没填用户名或密码：在表单里提示，不发请求", async () => {
    await render(<LoginScreen />);

    await fireEvent.press(screen.getByRole("button", { name: "登录" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入用户名或邮箱");

    await fireEvent.changeText(screen.getByLabelText("用户名或邮箱"), "alice");
    await fireEvent.press(screen.getByRole("button", { name: "登录" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入密码");
    expect(login).not.toHaveBeenCalled();
  });

  it("点演示账号：填入用户名和初始密码并登录（开发构建不需要验证码）", async () => {
    login.mockRejectedValue(new api.ApiError(401, api.ErrorCode.AUTH_ACCOUNT_NOT_FOUND, "账号不存在", null, "req"));
    await render(<LoginScreen />);

    await fireEvent.press(await screen.findByRole("button", { name: /Alice/ }));

    await waitFor(() => expect(login).toHaveBeenCalledWith("alice", "im-mall-demo", undefined));
    // 账号不存在时，错误提示里带“注册新账号”入口。
    expect(await screen.findByText("，或注册新账号")).toBeTruthy();
    await fireEvent.press(screen.getByText("，或注册新账号"));
    expect(mockPush).toHaveBeenCalledWith("/register");
  });
});

describe("注册页", () => {
  it("发送验证码前先校验邮箱；通过后开始倒计时", async () => {
    sendEmailCode.mockResolvedValue(undefined as never);
    await render(<RegisterScreen />);

    await fireEvent.press(screen.getByRole("button", { name: "发送验证码" }));
    expect(screen.getByText("请输入邮箱")).toBeTruthy();
    expect(sendEmailCode).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText("邮箱"), "alice@example.com");
    await fireEvent.press(screen.getByRole("button", { name: "发送验证码" }));

    await waitFor(() => expect(sendEmailCode).toHaveBeenCalledWith("alice@example.com", undefined));
    expect(await screen.findByRole("button", { name: "60 秒后重发" })).toBeDisabled();
    expect(screen.getByText("验证码已发送，请查收邮件（也请看看垃圾箱）")).toBeTruthy();
  });

  it("用户名自动转小写；密码长度够了才显示“已满足”", async () => {
    await render(<RegisterScreen />);

    await fireEvent.changeText(screen.getByLabelText("用户名"), "Alice_01");
    expect(screen.getByLabelText("用户名").props.value).toBe("alice_01");

    expect(screen.getByLabelText("5–20 位（未满足）")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("密码"), "secret");
    expect(screen.getByLabelText("5–20 位（已满足）")).toBeTruthy();
  });

  it("提交时逐项校验，错误显示在对应输入框下", async () => {
    await render(<RegisterScreen />);

    await fireEvent.press(screen.getByRole("button", { name: "注册并登录" }));

    expect(screen.getByText("请输入用户名")).toBeTruthy();
    expect(screen.getByText("请输入邮箱验证码")).toBeTruthy();
    expect(screen.getByText("请输入密码")).toBeTruthy();
    expect(useAuthStore.getState().status).not.toBe("authenticated");
  });
});
