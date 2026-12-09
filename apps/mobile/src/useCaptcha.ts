// 对应 apps/web/src/composables/useCaptcha.ts。
import { type CaptchaAnswer, type CaptchaData, createCaptcha } from "@im-mall/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "./errors";

// 开发构建不校验图形验证码（服务端 CAPTCHA_ENABLED=false），与 Web 端的 import.meta.env.DEV 相同。
export const captchaRequired = !__DEV__;

/**
 * 图形验证码：由服务端生成图片，校验一次即作废（无论对错），所以每次提交后都要 refresh()；过期前自动换一张。
 * code 是用户输入，refresh() 时清空。
 */
export function useCaptcha() {
  const [captcha, setCaptcha] = useState<CaptchaData | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [failure, setFailure] = useState("");
  const [code, setCode] = useState("");
  // 每次 refresh 递增，丢弃过期的响应（连续点击时只认最后一次）。
  const requestId = useRef(0);

  const refresh = useCallback(() => {
    const id = ++requestId.current;
    setCode("");
    setState("loading");
    createCaptcha().then(
      data => {
        if (id !== requestId.current) return;
        setCaptcha(data);
        setState("ready");
      },
      (error: unknown) => {
        if (id !== requestId.current) return;
        setCaptcha(null);
        setFailure(describeError(error));
        setState("failed");
      },
    );
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      requestId.current++;
    };
  }, [refresh]);

  // 过期前自动换一张：提前 5 秒，避免用户提交时刚好过期。
  useEffect(() => {
    if (!captcha) return;
    const timer = setTimeout(refresh, Math.max(captcha.expiresIn - 5, 1) * 1000);
    return () => clearTimeout(timer);
  }, [captcha, refresh]);

  /** 提交时使用；图片尚未加载成功时返回 undefined。开发构建（服务端通常关闭了图形验证码）没填时也返回 undefined。 */
  const answer = useCallback((): CaptchaAnswer | undefined => {
    if (__DEV__ && !code) return undefined;
    return captcha ? { id: captcha.id, code } : undefined;
  }, [captcha, code]);

  return { captcha, state, failure, code, setCode, refresh, answer };
}
