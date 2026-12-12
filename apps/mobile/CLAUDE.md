# 移动端（apps/mobile）

仓库级的规则见根目录 [CLAUDE.md](../../CLAUDE.md)。

## 界面重构的分支规则（合并回 `main` 后删掉本节和下一节）

- 集成分支是 `feat/mobile-redesign`：从它开分支，PR 的目标分支也是它。
- 不向 `main` 提交、推送或开 PR（本需求内优先于根目录 CLAUDE.md 的 Git 规则）。
- 全部页面完成并真机验收通过后，才把集成分支合并到 `main`；合并由人来做。

## 界面重构的范围

- 只重写界面。`src/` 里的 store 和业务逻辑保留，只有设计稿需要新的展示数据时才做小改动；页面现有功能不能丢，`test/ui/` 随页面一起改。
- 后端没有的功能不做、入口不显示：语音消息、音视频通话、引用回复、已读/未读、正在输入、置顶、免打扰、群公告、群昵称、全员禁言、聊天记录搜索、共同群聊、服务号、商品分享。
- 群头像用主色底的群图标代替拼图；联系人行不显示签名。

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
