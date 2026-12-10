import { ApiError, ErrorCode } from "@im-mall/api-client";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import LoginPage from "../src/pages/login.vue";
import RegisterPage from "../src/pages/register.vue";

const mocks = vi.hoisted(() => ({ register: vi.fn(), login: vi.fn(), sendCode: vi.fn(), demoAccounts: vi.fn() }));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  register: mocks.register,
  login: mocks.login,
  sendEmailCode: mocks.sendCode,
  listDemoAccounts: mocks.demoAccounts,
  // 每次请求图形验证码都返回新的 ID，便于断言提交的是哪一张。
  createCaptcha: () => Promise.resolve({ id: "cap-" + ++captchaCount, image: "data:image/webp;base64,", expiresIn: 120 }),
}));

let captchaCount = 0;

beforeEach(() => {
  captchaCount = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

async function mountPage(page: Component, path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path, component: page },
      { path: "/:all(.*)", component: { render: () => null } },
    ],
  });
  await router.push(path);
  const wrapper = mount(page, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

/** 等待 async-validator、请求 Promise 和 el-form-item 错误状态的防抖显示。 */
async function settle() {
  await flushPromises();
  await new Promise(resolve => setTimeout(resolve, 200));
  await flushPromises();
}

function input(wrapper: VueWrapper, selector: string) {
  return wrapper.find(`input[${selector}]`);
}

function fieldError(wrapper: VueWrapper, selector: string): string {
  const item = input(wrapper, selector).element.closest(".el-form-item");
  return item?.querySelector(".el-form-item__error")?.textContent?.trim() ?? "";
}

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll("button").find(item => item.text() === text);
  if (!found) throw new Error("找不到按钮：" + text);
  return found;
}

const CAPTCHA = 'placeholder="4 位字符"';

async function fillForSubmit(wrapper: VueWrapper) {
  await input(wrapper, 'autocomplete="username"').setValue("alice");
  await input(wrapper, 'autocomplete="email"').setValue("alice@example.com");
  await input(wrapper, 'autocomplete="one-time-code"').setValue("123456");
  const password = input(wrapper, 'autocomplete="new-password"');
  await password.setValue("secret123");
  return password;
}

describe("注册页", () => {
  it("提交注册不需要图形验证码", async () => {
    mocks.register.mockResolvedValue({ id: "u-1", username: "alice", displayName: "Alice", avatarUrl: null, email: "alice@example.com" });
    const wrapper = await mountPage(RegisterPage, "/register");
    await fillForSubmit(wrapper);

    await wrapper.find("form").trigger("submit");
    await settle();

    expect(mocks.register).toHaveBeenCalledWith({ username: "alice", email: "alice@example.com", code: "123456", password: "secret123" });
    wrapper.unmount();
  });

  it("用户名输入大写时自动转为小写", async () => {
    const wrapper = await mountPage(RegisterPage, "/register");
    await input(wrapper, 'autocomplete="username"').setValue("Alice_2026");
    await settle();

    expect((input(wrapper, 'autocomplete="username"').element as HTMLInputElement).value).toBe("alice_2026");
    wrapper.unmount();
  });

  it("同一个错误连续返回两次，第二次仍显示在字段下", async () => {
    mocks.register.mockRejectedValue(new ApiError(409, ErrorCode.AUTH_USERNAME_TAKEN, "用户名已被使用"));
    const wrapper = await mountPage(RegisterPage, "/register");
    const password = await fillForSubmit(wrapper);

    await wrapper.find("form").trigger("submit");
    await settle();
    expect(fieldError(wrapper, 'autocomplete="username"')).toBe("用户名已被使用");

    // 只改密码、不改用户名，再次提交：提交前的前端校验会先隐藏服务端错误。
    await password.setValue("secret456");
    await wrapper.find("form").trigger("submit");
    await settle();

    expect(mocks.register).toHaveBeenCalledTimes(2);
    expect(fieldError(wrapper, 'autocomplete="username"')).toBe("用户名已被使用");
    wrapper.unmount();
  });

  it("发送邮箱验证码时带上图形验证码，之后换一张并清空输入", async () => {
    mocks.sendCode.mockResolvedValue(null);
    const wrapper = await mountPage(RegisterPage, "/register");
    await input(wrapper, 'autocomplete="email"').setValue("new@example.com");
    await input(wrapper, CAPTCHA).setValue("ab3k");

    await button(wrapper, "发送验证码").trigger("click");
    await settle();

    // 输入时已转为大写
    expect(mocks.sendCode).toHaveBeenCalledWith("new@example.com", { id: "cap-1", code: "AB3K" });
    expect((input(wrapper, CAPTCHA).element as HTMLInputElement).value).toBe("");
    expect(captchaCount).toBe(2);
    expect(wrapper.text()).toContain("秒后重发");
    wrapper.unmount();
  });

  it("图形验证码错误显示在验证码框下，不会被换图时的清空输入清掉", async () => {
    mocks.sendCode.mockRejectedValue(new ApiError(400, ErrorCode.AUTH_CAPTCHA_INVALID, "图形验证码错误或已失效"));
    const wrapper = await mountPage(RegisterPage, "/register");
    await input(wrapper, 'autocomplete="email"').setValue("new@example.com");
    await input(wrapper, CAPTCHA).setValue("zzzz");

    await button(wrapper, "发送验证码").trigger("click");
    await settle();

    expect(fieldError(wrapper, CAPTCHA)).toBe("图形验证码错误或已失效");
    expect(captchaCount).toBe(2);
    wrapper.unmount();
  });

  it("修改出错的字段后清除该字段的服务端错误", async () => {
    mocks.sendCode.mockRejectedValue(new ApiError(409, ErrorCode.AUTH_EMAIL_TAKEN, "该邮箱已注册"));
    const wrapper = await mountPage(RegisterPage, "/register");
    await input(wrapper, 'autocomplete="email"').setValue("taken@example.com");
    await input(wrapper, CAPTCHA).setValue("ab3k");

    await button(wrapper, "发送验证码").trigger("click");
    await settle();
    expect(fieldError(wrapper, 'autocomplete="email"')).toBe("该邮箱已注册");

    await input(wrapper, 'autocomplete="email"').setValue("other@example.com");
    await settle();
    expect(fieldError(wrapper, 'autocomplete="email"')).toBe("");
    wrapper.unmount();
  });
});

describe("登录页", () => {
  it("表单登录带上图形验证码，失败后提示原因并换一张", async () => {
    mocks.demoAccounts.mockRejectedValue(new Error("offline"));
    mocks.login.mockRejectedValue(new ApiError(400, ErrorCode.AUTH_BAD_CREDENTIALS, "密码错误"));
    const wrapper = await mountPage(LoginPage, "/login");
    await input(wrapper, 'autocomplete="username"').setValue("newbie");
    await input(wrapper, 'autocomplete="current-password"').setValue("secret123");
    await input(wrapper, CAPTCHA).setValue("ab3k");

    await wrapper.find("form").trigger("submit");
    await settle();

    expect(mocks.login).toHaveBeenCalledWith("newbie", "secret123", { id: "cap-1", code: "AB3K" });
    expect(wrapper.text()).toContain("密码错误");
    expect(captchaCount).toBe(2);
    wrapper.unmount();
  });

  it("账号不存在时附带注册链接", async () => {
    mocks.demoAccounts.mockRejectedValue(new Error("offline"));
    mocks.login.mockRejectedValue(new ApiError(400, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, "账号不存在"));
    const wrapper = await mountPage(LoginPage, "/login");
    await input(wrapper, 'autocomplete="username"').setValue("nobody");
    await input(wrapper, 'autocomplete="current-password"').setValue("secret123");
    await input(wrapper, CAPTCHA).setValue("ab3k");

    await wrapper.find("form").trigger("submit");
    await settle();

    expect(wrapper.text()).toContain("账号不存在，请检查用户名或邮箱，或注册新账号");
    wrapper.unmount();
  });

  it("点击演示账号只填入表单，输入图形验证码后按普通登录提交", async () => {
    mocks.demoAccounts.mockResolvedValue({ password: "im-mall-demo", rows: [{ username: "alice", displayName: "Alice" }] });
    mocks.login.mockResolvedValue({ id: "u-1", username: "alice", displayName: "Alice", avatarUrl: null, email: null });
    const wrapper = await mountPage(LoginPage, "/login");

    const demo = wrapper.findAll("button").find(item => item.text().includes("Alice"))!;
    expect(demo.text()).toContain("alice · 已有好友");
    await demo.trigger("click");
    await settle();

    expect(mocks.login).not.toHaveBeenCalled();
    expect(demo.attributes("aria-pressed")).toBe("true");
    expect((input(wrapper, 'autocomplete="username"').element as HTMLInputElement).value).toBe("alice");
    expect((input(wrapper, 'autocomplete="current-password"').element as HTMLInputElement).value).toBe("im-mall-demo");
    expect(document.activeElement).toBe(input(wrapper, CAPTCHA).element);

    await input(wrapper, CAPTCHA).setValue("ab3k");
    await wrapper.find("form").trigger("submit");
    await settle();

    expect(mocks.login).toHaveBeenCalledWith("alice", "im-mall-demo", { id: "cap-1", code: "AB3K" });
    wrapper.unmount();
  });

  it("Web 端显示 Windows 桌面端安装包（GitHub Release）的下载链接", async () => {
    mocks.demoAccounts.mockRejectedValue(new Error("offline"));
    const wrapper = await mountPage(LoginPage, "/login");

    const link = wrapper.findAll("a").find(item => item.text() === "下载安装包")!;
    expect(link.attributes("href")).toBe("https://github.com/jeffhuien/IM-Mall/releases/latest");
    wrapper.unmount();
  });
});

describe("登录页的下载链接", () => {
  it("桌面端安装包旁显示“Android 版下载”，指向 GitHub Release", async () => {
    mocks.demoAccounts.mockResolvedValue({ password: "im-mall-demo", rows: [] });
    const wrapper = await mountPage(LoginPage, "/login");
    const link = (text: string) =>
      wrapper
        .findAll("a")
        .find(item => item.text() === text)
        ?.attributes();

    expect(link("Android 版下载")).toMatchObject({ href: "https://github.com/jeffhuien/IM-Mall/releases?q=Android&expanded=true", target: "_blank" });
    expect(link("下载安装包")).toMatchObject({ href: "https://github.com/jeffhuien/IM-Mall/releases/latest" });
    wrapper.unmount();
  });
});
