import { isAxiosError } from "axios";
import type { AuthSession } from "../auth/session";
import { createAxios, normalizeError, type RequestConfig, send } from "./api";
import { AuthExpiredError } from "./errors";

export interface HttpClient {
  /** 返回统一响应结构中的 data；失败抛 ApiError、NetworkError 或 AuthExpiredError。 */
  request<T>(config: RequestConfig): Promise<T>;
  get<T>(url: string, config?: RequestConfig): Promise<T>;
  delete<T>(url: string, config?: RequestConfig): Promise<T>;
  post<T>(url: string, data?: unknown, config?: RequestConfig): Promise<T>;
  put<T>(url: string, data?: unknown, config?: RequestConfig): Promise<T>;
  patch<T>(url: string, data?: unknown, config?: RequestConfig): Promise<T>;
}

/**
 * 所有业务 REST 调用的唯一出口，基于 axios：默认附加 Bearer，401 时刷新令牌后重试一次。
 * url 含版本号，如 "/v1/users/me"；健康检查等不带版本号的接口为 "/health"。
 * 身份只来自 access token，这里不附加任何自带的用户 ID。
 */
export function createHttpClient(options: { baseUrl: string; auth: AuthSession; fetch?: typeof fetch }): HttpClient {
  const { auth } = options;
  const instance = createAxios(options);

  instance.interceptors.request.use(async config => {
    if (!config.skipAuth) config.headers.set("Authorization", "Bearer " + (await auth.getAccessToken()));
    return config;
  });

  // 401 只表示认证失败（接口规范第 3 节）：无论错误码，刷新令牌后重试一次；重试仍然 401 则登录态失效。
  instance.interceptors.response.use(undefined, async (error: unknown) => {
    if (!isAxiosError(error) || error.response?.status !== 401 || !error.config || error.config.skipAuth) throw error;
    if (error.config.authRetried) throw new AuthExpiredError({ cause: normalizeError(error) });
    // 并发的 401 共享同一次刷新；refresh token 被拒绝时抛 AuthExpiredError，网络错误原样抛出。
    await auth.refresh();
    return instance.request({ ...error.config, authRetried: true });
  });

  const request = <T>(config: RequestConfig) => send<T>(instance, config);
  return {
    request,
    get: (url, config) => request({ ...config, method: "GET", url }),
    delete: (url, config) => request({ ...config, method: "DELETE", url }),
    post: (url, data, config) => request({ ...config, method: "POST", url, data }),
    put: (url, data, config) => request({ ...config, method: "PUT", url, data }),
    patch: (url, data, config) => request({ ...config, method: "PATCH", url, data }),
  };
}
