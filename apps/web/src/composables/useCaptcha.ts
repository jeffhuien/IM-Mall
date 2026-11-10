import type { components } from "@im-mall/api-client";
import type { CaptchaAnswer } from "@im-mall/im-core";
import { http } from "~/api/client";

type CaptchaData = components["schemas"]["CaptchaData"];

/**
 * 图形验证码：由服务端生成图片，校验一次即作废（无论对错），所以每次提交后都要 refresh()；过期前自动换一张。
 * code 是用户输入，refresh() 时清空。
 */
export function useCaptcha(code: { value: string }) {
  const captcha = ref<CaptchaData | null>(null);
  const state = ref<"loading" | "ready" | "failed">("loading");
  // 加载失败的原因（如获取过于频繁、服务暂不可用），鼠标悬停在按钮上时显示。
  const failure = ref("");

  // 过期前自动换一张：每次加载成功后按有效期重新计时，组件卸载时自动取消。
  const expiryDelay = ref(0);
  const expiry = useTimeoutFn(() => refresh(), expiryDelay, { immediate: false });

  async function load() {
    state.value = "loading";
    try {
      captcha.value = await http.post<CaptchaData>("/v1/captchas", undefined, { skipAuth: true });
      state.value = "ready";
      // 提前 5 秒换新，避免用户提交时刚好过期。
      expiryDelay.value = Math.max(captcha.value.expiresIn - 5, 1) * 1000;
      expiry.start();
    } catch (error) {
      captcha.value = null;
      failure.value = describeError(error);
      state.value = "failed";
    }
  }

  /** 换一张并清空输入。 */
  function refresh() {
    code.value = "";
    void load();
  }

  /** 提交时使用；图片尚未加载成功时返回 undefined。 */
  function answer(): CaptchaAnswer | undefined {
    return captcha.value ? { id: captcha.value.id, code: code.value } : undefined;
  }

  onMounted(load);

  return { captcha, state, failure, refresh, answer };
}
