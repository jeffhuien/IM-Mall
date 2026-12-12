// 主题 token（ui-design/mobile/样式规范.md 第 10 节），改数值时两边一起改。
// 样式写 className，tailwind.config.js 读本文件；只能传 JS 值的地方（图标色、占位文字色等）直接引入。
// tailwind.config.js 在 Node 里加载本文件，所以这里不要 import 其他模块。
// src/theme.ts 是旧页面在用的配色，页面都改完后删除。

export const colors = {
  primary50: "#EFF6FF",
  primary100: "#DBEAFE",
  primary300: "#93C5FD",
  primary600: "#2563EB",
  primary700: "#1D4ED8",
  primary800: "#1E40AF",

  ink: "#0F172A",
  text2: "#334155",
  muted: "#475569",
  subtle: "#64748B",
  placeholder: "#94A3B8",

  canvas: "#F5F7FB",
  surface: "#FFFFFF",
  fill: "#F1F5F9",
  fillSoft: "#F8FAFC",
  pressed: "#EEF2F7",
  divider: "#EEF2F7",
  line: "#E2E8F0",
  field: "#CBD5E1",
  mask: "rgba(15, 23, 42, 0.4)",
  toastBg: "rgba(15, 23, 42, 0.85)",
  callBg: "#0B1220",

  success: "#15803D",
  online: "#10B981",
  danger: "#DC2626",
  dangerText: "#B91C1C",
  dangerBg: "#FEF2F2",
  dangerBorder: "#FECACA",
  warning: "#B45309",
  warningBg: "#FFFBEB",
  warningText: "#92400E",
  mall: "#F97316",
  // 联系人页入口图标的底色（原型用 amber-500、emerald-600，样式规范没单列）。
  entryAmber: "#F59E0B",
  entryGreen: "#059669",
} as const;

// 头像：[底色, 文字色]，按用户 ID 哈希取一组
export const avatarPalette = [
  ["#DBEAFE", "#1E40AF"],
  ["#CCFBF1", "#115E59"],
  ["#FEF3C7", "#92400E"],
  ["#EDE9FE", "#5B21B6"],
  ["#FFE4E6", "#9F1239"],
  ["#CFFAFE", "#155E75"],
  ["#E0E7FF", "#3730A3"],
  ["#FAE8FF", "#86198F"],
] as const;

export const radius = {
  sheet: 24,
  bubble: 18,
  bubbleTail: 6,
  card: 16,
  groupAvatar: 14,
  md: 12,
  control: 10,
  segmentThumb: 9,
  full: 9999,
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, page: 16, authPage: 24, groupGap: 10 } as const;

export const size = {
  hitMin: 44,
  iconBtn: 44,
  icon: 24,
  tabIcon: 26,
  control: 48, // 输入框、主按钮
  search: 40,
  pushHeader: 52,
  tabItem: 56,
  sheetBtn: 54,
  row: 54,
  alertBtn: 52,
  sendBtn: 40,
  composerMin: 40,
  composerMax: 124,
  avatar: { xl: 96, lg: 72, conv: 52, md: 44, sm: 36, xs: 28 },
  bubbleMaxRatio: 0.78,
} as const;

// [字号, 行高, 字重]
export const font = {
  authTitle: [28, 35, "700"],
  tabTitle: [24, 24, "700"],
  brand: [20, 26, "700"],
  alertTitle: [17, 24, "600"],
  navTitle: [16, 22, "600"],
  body: [16, 24, "400"], // 气泡、列表主文字、面板按钮
  control: [15, 22, "400"], // 输入框、按钮（按钮用 600）
  secondary: [14, 21, "400"],
  caption: [13, 19, "400"],
  meta: [12, 17, "400"], // 时间、提示
  tab: [11, 14, "500"],
  badge: [11, 14, "600"],
} as const;

export const motion = {
  sheet: 220,
  fade: 180,
  push: 250,
  panel: 200,
  segment: 300,
  press: 120,
  longPress: 450,
  longPressMoveCancel: 8,
  toast: 1800,
} as const;
