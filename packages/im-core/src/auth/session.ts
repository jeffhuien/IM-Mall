import { type components, ErrorCode } from "@im-mall/api-client";
import { createAxios, send } from "../http/api";
import { ApiError, AuthExpiredError } from "../http/errors";
import type { TokenStore } from "./token-store";

export type AuthStatus = "restoring" | "anonymous" | "authenticated";
export type CurrentUser = components["schemas"]["CurrentUser"];
export type RegisterInput = components["schemas"]["RegisterRequest"];
export type ProfileInput = components["schemas"]["UpdateProfileRequest"];
/** 图形验证码的 ID 与用户输入的字符。 */
export type CaptchaAnswer = components["schemas"]["CaptchaAnswer"];
type TokenPair = components["schemas"]["TokenPair"];

export interface AuthSnapshot {
  status: AuthStatus;
  user: CurrentUser | null;
}

export interface AuthSession {
  subscribe(listener: () => void): () => void;
  /** 状态变化时返回新对象，未变化时返回同一引用。 */
  getSnapshot(): AuthSnapshot;
  /** 应用启动时调用一次；不会抛错，结束时状态为 anonymous 或 authenticated。 */
  restore(): Promise<void>;
  /** username 可以是用户名或邮箱。失败抛 ApiError 或 NetworkError。 */
  login(username: string, password: string, captcha: CaptchaAnswer): Promise<void>;
  /** 邮箱验证码注册，成功后直接处于登录状态。失败抛 ApiError 或 NetworkError。 */
  register(input: RegisterInput): Promise<void>;
  /** 修改当前用户的资料（P1 只有昵称），成功后更新快照中的 user。失败抛 ApiError 或 NetworkError。 */
  updateProfile(input: ProfileInput): Promise<CurrentUser>;
  /** 服务端退出失败也会清除本地登录态，不会抛错。 */
  logout(): Promise<void>;
  /** 供 HttpClient 使用，后续的实时连接也复用。 */
  getAccessToken(): Promise<string>;
  /** 强制刷新，单飞：并发调用共享同一次请求。 */
  refresh(): Promise<string>;
}

/** access token 剩余有效期不足该值时提前刷新。 */
const EXPIRY_MARGIN_MS = 30_000;

export function createAuthSession(options: {
  /** API 根地址，不含版本号：Web 为 "/api"；桌面端为 API 的绝对地址（如 https://example.com/api）。 */
  baseUrl: string;
  tokenStore: TokenStore;
  /** 测试注入用；不传时 axios 按平台选择请求方式。 */
  fetch?: typeof fetch;
}): AuthSession {
  const { tokenStore } = options;
  // 认证接口单独使用一个 axios 实例，不经过 HttpClient 的拦截器：它们不带或自带令牌，也不能触发 401 刷新。
  const api = createAxios(options);

  const listeners = new Set<() => void>();
  let snapshot: AuthSnapshot = { status: "restoring", user: null };
  let accessToken: string | null = null;
  let accessTokenExpiresAt = 0;
  let inflight: Promise<string> | null = null;
  // 登录或退出时递增；进行中的刷新完成时若已变化，丢弃结果，避免退出后又把令牌写回。
  let generation = 0;

  function setSnapshot(status: AuthStatus, user: CurrentUser | null) {
    if (snapshot.status === status && snapshot.user === user) return;
    snapshot = { status, user };
    for (const listener of listeners) listener();
  }

  function post<T>(url: string, data: unknown): Promise<T> {
    return send<T>(api, { method: "POST", url, data });
  }

  function keepAccessToken(tokens: TokenPair) {
    accessToken = tokens.accessToken;
    // 按客户端时钟计算，不解析 JWT。
    accessTokenExpiresAt = Date.now() + tokens.expiresIn * 1000;
  }

  async function clearLocal() {
    generation++;
    accessToken = null;
    accessTokenExpiresAt = 0;
    await tokenStore.clear();
    setSnapshot("anonymous", null);
  }

  function fetchCurrentUser(token: string): Promise<CurrentUser> {
    return send<CurrentUser>(api, { url: "/v1/users/me", headers: { Authorization: "Bearer " + token } });
  }

  /** 登录、注册成功后保存令牌并加载当前用户。 */
  async function signIn(tokens: TokenPair) {
    generation++;
    await tokenStore.save(tokens.refreshToken);
    keepAccessToken(tokens);
    setSnapshot("authenticated", await fetchCurrentUser(tokens.accessToken));
  }

  async function doRefresh(): Promise<string> {
    const started = generation;
    const refreshToken = await tokenStore.load();
    if (!refreshToken) {
      await clearLocal();
      throw new AuthExpiredError();
    }

    let tokens: TokenPair;
    try {
      tokens = await post<TokenPair>("/v1/auth/refresh", { refreshToken });
    } catch (error) {
      // 只有服务端明确拒绝才清除令牌；NetworkError、5xx 原样抛出，避免网络抖动把用户登出。
      if (error instanceof ApiError && error.code === ErrorCode.AUTH_REFRESH_TOKEN_INVALID) {
        if (started === generation) await clearLocal();
        throw new AuthExpiredError({ cause: error });
      }
      throw error;
    }

    if (started !== generation) throw new AuthExpiredError();
    // 先持久化新 refresh token：旧令牌已被服务端轮换，丢失新令牌就只能重新登录。
    await tokenStore.save(tokens.refreshToken);
    keepAccessToken(tokens);
    return tokens.accessToken;
  }

  function refresh(): Promise<string> {
    inflight ??= doRefresh().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function getAccessToken(): Promise<string> {
    if (accessToken && accessTokenExpiresAt - Date.now() > EXPIRY_MARGIN_MS) return accessToken;
    return refresh();
  }

  function patchMe(input: ProfileInput, token: string): Promise<CurrentUser> {
    return send<CurrentUser>(api, { method: "PATCH", url: "/v1/users/me", data: input, headers: { Authorization: "Bearer " + token } });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getSnapshot: () => snapshot,

    async restore() {
      setSnapshot("restoring", null);
      try {
        if (!(await tokenStore.load())) {
          setSnapshot("anonymous", null);
          return;
        }
        const user = await fetchCurrentUser(await refresh());
        setSnapshot("authenticated", user);
      } catch {
        // refresh token 被拒绝时已在 doRefresh 中清除令牌；网络错误保留令牌，下次加载页面时再试；
        // TokenStore 读取失败也落到这里。restore 不抛错，路由守卫依赖它总能结束。
        setSnapshot("anonymous", null);
      }
    },

    async login(username, password, captcha) {
      await signIn(await post<TokenPair>("/v1/auth/login", { username, password, captcha }));
    },

    async register(input) {
      await signIn(await post<TokenPair>("/v1/auth/register", input));
    },

    async updateProfile(input) {
      const started = generation;
      let user: CurrentUser;
      try {
        user = await patchMe(input, await getAccessToken());
      } catch (error) {
        // 与 HttpClient 相同：401 时刷新令牌后重试一次。
        if (!(error instanceof ApiError && error.status === 401)) throw error;
        user = await patchMe(input, await refresh());
      }
      // 期间退出或换了账号时不写回。
      if (started === generation && snapshot.status === "authenticated") setSnapshot("authenticated", user);
      return user;
    },

    async logout() {
      const refreshToken = await tokenStore.load();
      try {
        if (refreshToken) {
          await post("/v1/auth/logout", { refreshToken });
        }
      } catch {
        // 网络失败不阻止本地退出。
      } finally {
        await clearLocal();
      }
    },

    getAccessToken,

    refresh,
  };
}
