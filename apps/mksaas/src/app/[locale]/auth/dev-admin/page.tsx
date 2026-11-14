import { DevAdminLogin } from '@/components/auth/dev-admin-login';
import { notFound } from 'next/navigation';

/**
 * 开发专用：主站脚本 app/scripts/dev_mall_admin_link.py 生成的登录链接落地页。
 *
 * 只在本机开发（next dev）时存在；生产构建直接 404，避免把“票据放在 URL 里”的流程带到线上。
 * 生产环境的商城登录仍走 P1-06 的 iframe 握手页。
 */
export default function DevAdminLoginPage() {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }

  return <DevAdminLogin />;
}
