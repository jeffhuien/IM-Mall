import { localeRedirect } from '@/i18n/navigation';
import { Routes } from '@/routes';
import type { Locale } from 'next-intl';

/**
 * 首页即商品列表（订阅方案与积分包），直接跳到定价页
 */
export default async function HomePage(props: {
  params: Promise<{ locale: Locale }>;
}) {
  const { locale } = await props.params;
  localeRedirect({ href: Routes.Pricing, locale });
}
