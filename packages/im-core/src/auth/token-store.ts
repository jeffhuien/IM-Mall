/** refresh token 的持久化，由各端平台层实现。异步接口兼容移动端的 SecureStore。 */
export interface TokenStore {
  load(): Promise<string | null>;
  save(refreshToken: string): Promise<void>;
  clear(): Promise<void>;
}
