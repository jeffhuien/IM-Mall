// 全应用唯一的 axios 实例与请求函数。get/post/patch/del 返回统一响应结构中的 data；
// 失败抛 ApiError（服务端返回了错误码）或 NetworkError（没有拿到响应）。
// 附加令牌、401 时刷新重试由 auth.ts 在这个实例上注册的拦截器完成。
import { type AxiosRequestConfig, create, isAxiosError } from "axios";
import { ErrorCode } from "./error-codes";
import { ApiError, NetworkError } from "./errors";

declare module "axios" {
  interface AxiosRequestConfig {
    /** 不附加 access token：登录、刷新、验证码、演示账号等公开接口。 */
    skipAuth?: boolean;
    /** 内部标记：401 后已刷新令牌重试过，不再重试。 */
    authRetried?: boolean;
  }
}

/** 统一响应结构，与 docs/engineering/接口规范.md 第 3 节、apps/server/app/core/responses.py 保持一致。 */
export type ApiEnvelope<T = unknown> = {
  code: number;
  data: T | null;
  msg: string;
  requestId: string;
};

/** baseURL 由 setupApi 设置（Web 为 "/api"）；超时后按网络错误处理。 */
export const http = create({ timeout: 15_000 });

/** 返回内容里有密码、令牌、验证码、票据或带签名地址的接口，调试日志不打印内容（日志规范 4.3 节）。 */
const SECRET_URL = /^\/v1\/(auth|captchas|demo-accounts|integrations|uploads|files)\b/;

/** 只用于开发调试：每个请求结束时把方法、路径、状态码和返回内容交给 log。不含请求头、请求体和查询参数。 */
export function logRequests(log: (line: string, body?: unknown) => void) {
  const print = (config: AxiosRequestConfig, status: number | string, body?: unknown) =>
    log(`[api] ${config.method?.toUpperCase()} ${config.url} → ${status}`, SECRET_URL.test(config.url ?? "") ? "（内容不打印）" : body);
  http.interceptors.response.use(
    response => {
      print(response.config, response.status, response.data);
      return response;
    },
    (error: unknown) => {
      if (isAxiosError(error) && error.config) print(error.config, error.response?.status ?? error.message, error.response?.data);
      throw error;
    },
  );
}

function isEnvelope(body: unknown): body is ApiEnvelope {
  return typeof body === "object" && body !== null && typeof (body as ApiEnvelope).code === "number" && typeof (body as ApiEnvelope).msg === "string";
}

/** 把 axios 的错误转为 ApiError 或 NetworkError；其他错误（如 AuthExpiredError）原样返回。 */
export function toApiError(error: unknown): unknown {
  if (!isAxiosError(error)) return error;
  if (!error.response) return new NetworkError({ cause: error });
  const { status, data } = error.response;
  if (isEnvelope(data)) return new ApiError(status, data.code, data.msg, data.data, data.requestId);
  // 反向代理等返回的非统一结构响应：按 HTTP 状态码兜底（接口规范第 9 节）。
  return new ApiError(status, status * 1000, "请求失败：" + status);
}

/** 发出请求并解开统一响应结构：code 为 0 时返回 data，否则抛出 ApiError。url 含版本号，如 "/v1/users/me"。 */
export async function request<T>(config: AxiosRequestConfig): Promise<T> {
  const response = await http.request<unknown>(config).catch((error: unknown) => {
    throw toApiError(error);
  });
  const body = response.data;
  if (!isEnvelope(body)) throw new ApiError(response.status, ErrorCode.INTERNAL_ERROR, "响应格式不正确");
  if (body.code !== ErrorCode.OK) throw new ApiError(response.status, body.code, body.msg, body.data, body.requestId);
  return body.data as T;
}

export const get = <T>(url: string, config?: AxiosRequestConfig) => request<T>({ ...config, method: "GET", url });
export const post = <T>(url: string, data?: unknown, config?: AxiosRequestConfig) => request<T>({ ...config, method: "POST", url, data });
export const patch = <T>(url: string, data?: unknown, config?: AxiosRequestConfig) => request<T>({ ...config, method: "PATCH", url, data });
export const put = <T>(url: string, data?: unknown, config?: AxiosRequestConfig) => request<T>({ ...config, method: "PUT", url, data });
export const del = <T>(url: string, config?: AxiosRequestConfig) => request<T>({ ...config, method: "DELETE", url });
