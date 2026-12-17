# 移动端（apps/mobile）

仓库级的规则见根目录 [CLAUDE.md](../../CLAUDE.md)。

## 样式

原型和数值以 `ui-design/mobile/` 与其中的 `样式规范.md` 为准。用 NativeWind v4（Tailwind CSS 3），样式写 `className`。

- 颜色、圆角、字号只在 `src/tokens.ts` 定义，类名就是 token 名：
  - 颜色：`bg-surface`、`bg-primary600`、`text-ink`、`text-subtle`、`border-line`
  - 圆角：`rounded-control`、`rounded-card`、`rounded-bubble`
  - 字号：`text-body`、`text-caption`、`text-meta`（带行高和字重，需要加粗时再写 `font-semibold`）
- 页面里不写裸色值（`#2563EB`、`text-gray-500`）；白色可以写 `text-white`。
- 间距和尺寸用 Tailwind 默认刻度（1 = 4），刻度里没有的写 `h-[52px]`。
- 按下、禁用状态用 `active:`、`disabled:`。
- 类名写完整的字符串，不拼接（`bg-${name}` 不会生成样式）。
- 只能传 JS 值的地方（图标色、`placeholderTextColor`、动画时长）从 `src/tokens.ts` 引入。
- 运行时才知道的值（如按参数算的头像大小）用 `style`。
- `SafeAreaView` 上只写 `flex-1` 和底色，内边距写在里面的 `View` 上：浏览器里它自己的安全区内边距会盖掉 `className` 的内边距。
- `src/theme.ts` 和 `StyleSheet.create` 是改版前的写法：新代码不用，改到哪个页面换掉哪个。

## 组件

- 基础组件（按钮、输入框、头像、底部面板等）放 `src/components/ui/`，业务组件放 `src/components/`。需要时再建，不引入 UI 组件库。
- 现有基础组件：`Button`、`TextField`、`IconButton`、`Icon`、`Avatar`（`group` 为群头像，`bot` 为 AI 助手头像）、`Badge`、`ActionSheet`（底部操作面板）、`ConfirmDialog`、`Toast` + `useToast`、`Segmented`（分段器）、`PushHeader`（二级页顶栏）。页面先用这些，不够再加；不要在页面里重写按钮、输入框的样式。
- 图标用 `Icon`：路径从 `ui-design/mobile/chat.html` 的 `ICONS` 复制到 `src/components/ui/Icon.tsx`，名字保持一致。不用文字符号（›、＋、✓）和 emoji 当图标。
- 可点区域不小于 44×44；只有图标的按钮要有 `accessibilityLabel`。

## 配置上要注意的

- `metro.config.js` 的 `inlineRem: 16` 不能去掉：原生端默认 1rem = 14，间距会和设计稿对不上。
- 改了 `tailwind.config.js` 或 `src/tokens.ts` 后用 `pnpm dev --clear` 重启。
- `test/ui/` 里 `jest.mock` 的工厂函数中写 JSX，不写 `React.createElement`：NativeWind 的 babel 插件会把它改成工厂外的变量，jest 报错。
- 测试不生成 Tailwind 样式，样式对不对要在手机上看。
- 加原生依赖用 `pnpm exec expo install`，让它选和 Expo SDK 匹配的版本。
