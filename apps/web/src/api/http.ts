import type { ApiErrorBody } from "@im-mall/api-client";

/** 后端统一错误结构 {"error": {code, message}} 在前端对应的异常。 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * 所有 REST 调用的唯一出口：同源 /api 前缀、携带 Cookie、解析统一错误结构。
 * 身份只来自服务端签发的会话，这里不附加任何自带的用户 ID 头。
 */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch("/api" + path, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(response.status, body?.error?.code ?? "http_error", body?.error?.message ?? "请求失败：" + response.status);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
