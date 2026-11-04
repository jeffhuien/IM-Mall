import { ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import RegisterPage from "../src/pages/register.vue";

const mocks = vi.hoisted(() => ({ register: vi.fn(), post: vi.fn() }));

vi.mock("~/api/client", () => ({
  auth: {
    getSnapshot: () => ({ status: "anonymous", user: null }),
    subscribe: () => () => {},
    register: mocks.register,
  },
  http: { post: mocks.post },
}));

afterEach(() => {
  vi.clearAllMocks();
});

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/register", component: RegisterPage },
      { path: "/:all(.*)", component: { render: () => null } },
    ],
  });
  await router.push("/register");
  const wrapper = mount(RegisterPage, { global: { plugins: [router] }, attachTo: document.body });
  return wrapper;
}

/** 等待 async-validator、请求 Promise 和 el-form-item 错误状态的防抖显示。 */
async function settle() {
  await flushPromises();
  await new Promise(resolve => setTimeout(resolve, 200));
  await flushPromises();
}

function fieldError(wrapper: Awaited<ReturnType<typeof mountPage>>, autocomplete: string): string {
  const item = wrapper.find(`input[autocomplete="${autocomplete}"]`).element.closest(".el-form-item");
  return item?.querySelector(".el-form-item__error")?.textContent?.trim() ?? "";
}

describe("注册页的服务端字段错误", () => {
  it("同一个错误连续返回两次，第二次仍显示在字段下", async () => {
    mocks.register.mockRejectedValue(new ApiError(409, ErrorCode.AUTH_USERNAME_TAKEN, "用户名已被使用"));
    const wrapper = await mountPage();
    await wrapper.find('input[autocomplete="username"]').setValue("alice");
    await wrapper.find('input[autocomplete="email"]').setValue("alice@example.com");
    await wrapper.find('input[autocomplete="one-time-code"]').setValue("123456");
    const passwords = wrapper.findAll('input[autocomplete="new-password"]');
    await passwords[0]!.setValue("secret123");
    await passwords[1]!.setValue("secret123");

    await wrapper.find("form").trigger("submit");
    await settle();
    expect(fieldError(wrapper, "username")).toBe("用户名已被使用");

    // 只改密码、不改用户名，再次提交：提交前的前端校验会先隐藏服务端错误。
    await passwords[0]!.setValue("secret456");
    await passwords[1]!.setValue("secret456");
    await wrapper.find("form").trigger("submit");
    await settle();

    expect(mocks.register).toHaveBeenCalledTimes(2);
    expect(fieldError(wrapper, "username")).toBe("用户名已被使用");
    wrapper.unmount();
  });

  it("修改出错的字段后清除该字段的服务端错误", async () => {
    mocks.post.mockRejectedValue(new ApiError(409, ErrorCode.AUTH_EMAIL_TAKEN, "该邮箱已注册"));
    const wrapper = await mountPage();
    await wrapper.find('input[autocomplete="email"]').setValue("taken@example.com");

    await wrapper
      .findAll("button")
      .find(button => button.text() === "获取验证码")!
      .trigger("click");
    await settle();
    expect(fieldError(wrapper, "email")).toBe("该邮箱已注册");

    await wrapper.find('input[autocomplete="email"]').setValue("other@example.com");
    await settle();
    expect(fieldError(wrapper, "email")).toBe("");
    wrapper.unmount();
  });
});
