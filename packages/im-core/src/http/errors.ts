/** 统一响应结构中 code 不为 0 时对应的异常。message 即服务端的 msg，可直接展示给用户。 */
export class ApiError extends Error {
  constructor(
    /** HTTP 状态码。 */
    readonly status: number,
    /** 错误码，见 @im-mall/api-client 的 ErrorCode。 */
    readonly code: number,
    message: string,
    /** 个别错误码带明细，如参数校验失败的 fields、限流的 retryAfter。 */
    readonly data: unknown = null,
    /** 服务端请求 ID，用于排查日志；响应不是统一结构时为 null。 */
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** 登录态已失效（refresh token 缺失、被拒绝，或刷新后仍然 401），需要重新登录。 */
export class AuthExpiredError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("登录已失效，请重新登录", options);
    this.name = "AuthExpiredError";
  }
}

/** 请求没有拿到响应：断网、超时、DNS 失败等。cause 为底层错误。 */
export class NetworkError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("无法连接服务器，请稍后重试", options);
    this.name = "NetworkError";
  }
}
