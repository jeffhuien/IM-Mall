// 登录与令牌（docs/design/P1-01 6.5 节）。只管令牌，不保存“当前用户是谁”，那是各端状态层的事。
//
// - access token 只放在内存（下面的模块变量）；refresh token 由各端注入的 TokenStorage 保存。
// - 业务请求自动附加 access token；收到 401 时刷新令牌后重试一次（下面注册的两个拦截器）。
// - refresh token 被服务端拒绝时，清除令牌并调用 onSessionExpired，由各端回到登录页。
import { isAxiosError } from "axios";
import { getMe } from "./api/users";
import { ErrorCode } from "./error-codes";
import { ApiError, AuthExpiredError } from "./errors";
import { get, http, post, toApiError } from "./http";
import type { CaptchaAnswer, CaptchaData, CurrentUser, DemoAccounts, RegisterInput, TokenPair } from "./types";

/** refresh token 的持久化方式：Web 为 sessionStorage，桌面端为主进程加密存储，移动端为 SecureStore。 */
export interface TokenStorage {
  load(): Promise<string | null>;
  save(refreshToken: string): Promise<void>;
  clear(): Promise<void>;
}

/** access token 剩余有效期不足 30 秒时提前刷新。 */
const EXPIRY_MARGIN_MS = 30_000;

let storage: TokenStorage | null = null;
let onSessionExpired = () => {};
let accessToken: string | null = null;
let accessTokenExpiresAt = 0;
/** 进行中的刷新：并发调用共用这一次请求。 */
let refreshing: Promise<string> | null = null;

/** 应用启动时调用一次。 */
export function setupApi(options: {
  /** API 根地址，不含版本号：Web 为 "/api"；桌面端为 API 的绝对地址。 */
  baseUrl: string;
  tokenStorage: TokenStorage;
  /** refresh token 被拒绝（登录过期、被其他设备踢下线）时调用。 */
  onSessionExpired: () => void;
  /** 只在测试中使用：注入假的 fetch。 */
  fetch?: typeof fetch;
}) {
  http.defaults.baseURL = options.baseUrl;
  if (options.fetch) {
    http.defaults.adapter = "fetch";
    http.defaults.env = { ...http.defaults.env, fetch: options.fetch };
  }
  storage = options.tokenStorage;
  onSessionExpired = options.onSessionExpired;
}

function tokenStorage(): TokenStorage {
  if (!storage) throw new Error("请先调用 setupApi");
  return storage;
}

function keepAccessToken(tokens: TokenPair) {
  accessToken = tokens.accessToken;
  // 按客户端时钟计算，不解析 JWT。
  accessTokenExpiresAt = Date.now() + tokens.expiresIn * 1000;
}

async function clearTokens() {
  accessToken = null;
  accessTokenExpiresAt = 0;
  await tokenStorage().clear();
}

/** 登录态失效：清除令牌、通知应用，返回要抛出的错误。 */
async function endSession(cause?: unknown): Promise<AuthExpiredError> {
  await clearTokens();
  onSessionExpired();
  return new AuthExpiredError({ cause });
}

async function doRefresh(): Promise<string> {
  const refreshToken = await tokenStorage().load();
  if (!refreshToken) throw await endSession();

  let tokens: TokenPair;
  try {
    tokens = await post<TokenPair>("/v1/auth/refresh", { refreshToken }, { skipAuth: true });
  } catch (error) {
    // 只有服务端明确拒绝才算登录失效；网络错误、5xx 原样抛出，避免网络抖动把用户登出。
    if (error instanceof ApiError && error.code === ErrorCode.AUTH_REFRESH_TOKEN_INVALID) throw await endSession(error);
    throw error;
  }

  // 先保存新的 refresh token：旧的已被服务端轮换作废，丢了新的就只能重新登录。
  await tokenStorage().save(tokens.refreshToken);
  keepAccessToken(tokens);
  return tokens.accessToken;
}

/** 用 refresh token 换一对新令牌，返回新的 access token。 */
export function refresh(): Promise<string> {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** 返回可用的 access token；快过期时先刷新。HTTP 请求和 Socket.IO 连接都从这里取令牌。 */
export async function getAccessToken(): Promise<string> {
  if (accessToken && accessTokenExpiresAt - Date.now() > EXPIRY_MARGIN_MS) return accessToken;
  return refresh();
}

// 业务请求自动带上 access token（skipAuth 的公开接口除外）。
http.interceptors.request.use(async config => {
  if (!config.skipAuth) config.headers.set("Authorization", "Bearer " + (await getAccessToken()));
  return config;
});

// 401 只表示认证失败（接口规范第 3 节）：刷新令牌后重试一次；重试后仍然 401 就是登录失效。
http.interceptors.response.use(undefined, async (error: unknown) => {
  if (!isAxiosError(error) || error.response?.status !== 401 || !error.config || error.config.skipAuth) throw error;
  if (error.config.authRetried) throw await endSession(toApiError(error));
  await refresh();
  return http.request({ ...error.config, authRetried: true });
});

async function signIn(tokens: TokenPair): Promise<CurrentUser> {
  await tokenStorage().save(tokens.refreshToken);
  keepAccessToken(tokens);
  return getMe();
}

/** username 可以是用户名或邮箱。成功后返回当前用户。 */
export async function login(username: string, password: string, captcha: CaptchaAnswer | undefined): Promise<CurrentUser> {
  return signIn(await post<TokenPair>("/v1/auth/login", { username, password, captcha }, { skipAuth: true }));
}

/** 邮箱验证码注册，成功后直接处于登录状态，返回当前用户。 */
export async function register(input: RegisterInput): Promise<CurrentUser> {
  return signIn(await post<TokenPair>("/v1/auth/register", input, { skipAuth: true }));
}

/**
 * 应用启动时调用：有 refresh token 就换取 access token 并返回当前用户，否则返回 null。不会抛错。
 * 网络错误时保留 refresh token，下次打开页面再试。
 */
export async function restore(): Promise<CurrentUser | null> {
  try {
    if (!(await tokenStorage().load())) return null;
    await refresh();
    return await getMe();
  } catch {
    return null;
  }
}

/** 通知服务端作废 refresh token，再清除本地令牌。服务端请求失败也会清除本地令牌，不会抛错。 */
export async function logout(): Promise<void> {
  try {
    const refreshToken = await tokenStorage().load();
    if (refreshToken) await post("/v1/auth/logout", { refreshToken }, { skipAuth: true });
  } catch {
    // 网络失败不阻止本地退出。
  } finally {
    await clearTokens();
  }
}

/** 图形验证码：校验一次即作废，每次提交后都要重新获取。 */
export const createCaptcha = () => post<CaptchaData>("/v1/captchas", undefined, { skipAuth: true });

/** 发送注册用的邮箱验证码。 */
export const sendEmailCode = (email: string, captcha: CaptchaAnswer | undefined) => post<null>("/v1/auth/send-email-code", { email, purpose: "register", captcha }, { skipAuth: true });

/** 演示账号列表（登录页和好友页的快捷入口）。 */
export const listDemoAccounts = () => get<DemoAccounts>("/v1/demo-accounts", { skipAuth: true });
