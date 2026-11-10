import { defineConfig, presetWind3 } from "unocss";

// 与 ui-design 原型的 Tailwind 3.4（CDN）保持一致：presetWind3 兼容 Tailwind v3 的类名与默认值，
// theme 取自原型 <head> 里的 tailwind.config，模板中的类名可以从原型直接照搬。
// 原型关闭了 Preflight，用 styles/main.css 中的极简重置代替。
export default defineConfig({
  presets: [presetWind3()],
  // 头像配色、状态点等类名写在 .ts 的数据里，也需要扫描。
  content: {
    pipeline: {
      include: [/\.(vue|ts|html)($|\?)/],
    },
  },
  theme: {
    colors: {
      primary: {
        50: "#EFF6FF",
        100: "#DBEAFE",
        200: "#BFDBFE",
        300: "#93C5FD",
        400: "#60A5FA",
        600: "#2563EB",
        700: "#1D4ED8",
        800: "#1E40AF",
        900: "#1E3A8A",
      },
      ink: "#0F172A",
      muted: "#475569",
      subtle: "#64748B",
      line: "#E2E8F0",
      field: "#CBD5E1",
      canvas: "#F5F7FB",
      success: "#15803D",
      danger: "#DC2626",
      warning: "#B45309",
    },
    fontFamily: {
      sans: '"Open Sans","Noto Sans SC",system-ui,sans-serif',
      display: 'Poppins,"Noto Sans SC",system-ui,sans-serif',
      mono: '"JetBrains Mono",ui-monospace,monospace',
    },
  },
});
