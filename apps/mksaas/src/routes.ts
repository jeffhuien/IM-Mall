/**
 * The routes for the application
 *
 * 商城不允许自行登录/注册：没有 login、register、forgot-password、reset-password 页面，
 * 未登录访问受保护页面会跳转商城自己的 SSO 页（见 middleware）；SSO 页顶层打开时按失败处理。
 */
export enum Routes {
  Root = '/',

  // 商品（订阅方案与积分包）
  Pricing = '/pricing',
  // 商城商品列表（SSO 后的默认落地页）
  Goods = '/goods',

  // auth routes
  Sso = '/auth/im-sso',
  AuthError = '/auth/error',

  // dashboard routes
  Dashboard = '/dashboard',
  AdminUsers = '/admin/users',
  AdminGoods = '/admin/goods',
  SettingsProfile = '/settings/profile',
  SettingsBilling = '/settings/billing',
  SettingsCredits = '/settings/credits',
  SettingsSecurity = '/settings/security',

  // payment processing
  Payment = '/payment',
}

/**
 * The routes that are protected and require authentication
 */
export const protectedRoutes = [
  Routes.Dashboard,
  Routes.AdminUsers,
  Routes.AdminGoods,
  Routes.SettingsProfile,
  Routes.SettingsBilling,
  Routes.SettingsCredits,
  Routes.SettingsSecurity,
  Routes.Payment,
];
