import { type ApiEnvelope, ErrorCode } from "@im-mall/api-client";
import axios, { type AxiosInstance, type AxiosRequestConfig, isAxiosError } from "axios";
import { ApiError, NetworkError } from "./errors";

declare module "axios" {
  interface AxiosRequestConfig {
    /** 不附加 access token，用于健康检查、演示账号等公开接口。 */
    skipAuth?: boolean;
    /** 内部标记：401 后已刷新令牌重试过，不再重试。 */
    authRetried?: boolean;
  }
}

export type RequestConfig = AxiosRequestConfig;

/** 请求超时：超过后按网络错误处理。 */
const TIMEOUT_MS = 15_000;

export function createAxios(options: { baseUrl: string; fetch?: typeof fetch }): AxiosInstance {
  return axios.create({
    baseURL: options.baseUrl,
    timeout: TIMEOUT_MS,
    // 传入 fetch 时改用 fetch 适配器（测试注入假 fetch）；否则由 axios 按平台选择（浏览器与 React Native 用 XHR）。
    ...(options.fetch && { adapter: "fetch", env: { fetch: options.fetch } }),
  });
}

function isEnvelope(body: unknown): body is ApiEnvelope {
  return typeof body === "object" && body !== null && typeof (body as ApiEnvelope).code === "number" && typeof (body as ApiEnvelope).msg === "string";
}

/** 把 axios 的错误转为 ApiError 或 NetworkError；其他错误（如 AuthExpiredError）原样返回。 */
export function normalizeError(error: unknown): unknown {
  if (!isAxiosError(error)) return error;
  if (!error.response) return new NetworkError({ cause: error });
  const { status, data } = error.response;
  if (isEnvelope(data)) return new ApiError(status, data.code, data.msg, data.data, data.requestId);
  // 反向代理等返回的非统一结构响应：按 HTTP 状态码兜底（接口规范第 9 节）。
  return new ApiError(status, status * 1000, "请求失败：" + status);
}

/** 发出请求并解开统一响应结构：code 为 0 时返回 data，否则抛出 ApiError。 */
export async function send<T>(instance: AxiosInstance, config: RequestConfig): Promise<T> {
  const response = await instance.request<unknown>(config).catch((error: unknown) => {
    throw normalizeError(error);
  });
  const body = response.data;
  if (!isEnvelope(body)) throw new ApiError(response.status, ErrorCode.INTERNAL_ERROR, "响应格式不正确");
  if (body.code !== ErrorCode.OK) throw new ApiError(response.status, body.code, body.msg, body.data, body.requestId);
  return body.data as T;
}
