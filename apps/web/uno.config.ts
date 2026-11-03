import type { IconifyJSON } from "@iconify/types";
import { defineConfig, presetAttributify, presetIcons, presetWind4 } from "unocss";

// 预设取自 Vitesse Lite 模板；未使用其网页字体预设（Google Fonts 在国内访问不稳定）。
// presetWind4 的重置样式对按钮等元素使用低优先级选择器，不会覆盖 Element Plus 组件样式。
// 暗色模式使用 html.dark 类，与 Element Plus 的暗色主题一致。
export default defineConfig({
  presets: [
    presetWind4(),
    presetAttributify(),
    // 图标以类名使用，如 i-carbon-chat；图标集由 @iconify-json/* 包提供。
    presetIcons({
      scale: 1.2,
      warn: true,
      // 显式注册图标集，不依赖自动从 node_modules 查找：preset-icons 检测到 VSCODE_CWD 时会认为运行在
      // UnoCSS 的 VS Code 插件中并跳过本地查找，而 VS Code 内置终端也会设置该变量，导致在其中运行
      // dev/build 时图标全部加载失败。新增图标集时安装 @iconify-json/<名称> 并在此登记。
      collections: {
        carbon: () => import("@iconify-json/carbon/icons.json", { with: { type: "json" } }).then(i => i.default as IconifyJSON),
      },
    }),
  ],
});
