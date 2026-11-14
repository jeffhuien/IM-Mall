import { ImSsoClient } from '@/components/auth/im-sso-client';

/**
 * 主站 iframe SSO 的握手页（docs/design/P1-06-商城入口与SSO.md）。
 * 只负责与宿主完成 postMessage 握手并兑换会话，不展示商城的其他内容。
 */
export default function ImSsoPage() {
  return <ImSsoClient />;
}
