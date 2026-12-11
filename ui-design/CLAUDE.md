# ui-design 静态原型规则

本目录是 IM Mall 的 UI 静态原型，**只用于界面展示**，不连接后端，也不作为正式代码。正式实现在 `apps/web`（Vue 3 + UnoCSS + Element Plus），原型只负责定下样式和交互方式。

新页面一律沿用登录、注册两页已经确定的设计语言；以 `pages/login.html`、`pages/register.html` 为准，`pages/auth-states.html` 是样式和状态的速查表。应用内页面（聊天等）以 `pages/chat.html` 为准。

**UI 呈现最完整的功能细节，与 PRD 的阶段划分无关。** PRD 里标为后续阶段或“非目标”的能力（图片 / 文件 / 语音消息、已读、撤回、引用回复、音视频通话、AI 助手、群公告、免打扰、置顶、备注等），在原型里照样设计出来，并尽量在本地模拟可交互；不要用“将在后续阶段开放”之类的提示代替。整体交互布局参考 QQ 桌面端（导航栏 + 会话列表 + 消息区 + 右侧详情面板），但使用本项目自己的品牌、配色和文案。

## 1. 文件与技术约定

- **一个页面一个 HTML 文件**，放在 `pages/`，文件名用小写短横线（如 `chat.html`、`friend-requests.html`）。不建共享的 js/css 文件，每个页面能单独双击打开（`file://`）。
- 依赖全部走 CDN，版本固定，不要升级或混用：

  | 依赖 | 地址 |
  |---|---|
  | Element Plus 样式 | `https://cdn.jsdelivr.net/npm/element-plus@2.9.1/dist/index.css` |
  | Vue（全局构建，含模板编译器） | `https://cdn.jsdelivr.net/npm/vue@3.5.13/dist/vue.global.prod.js` |
  | Element Plus | `https://cdn.jsdelivr.net/npm/element-plus@2.9.1/dist/index.full.min.js` |
  | 中文语言包 | `https://cdn.jsdelivr.net/npm/element-plus@2.9.1/dist/locale/zh-cn.min.js` |
  | 图标 | `https://cdn.jsdelivr.net/npm/@element-plus/icons-vue@2.3.1/dist/index.iife.min.js` |
  | Tailwind（只负责布局） | `https://cdn.tailwindcss.com/3.4.17` |

- **新页面的 `<head>`、主题变量、Tailwind 配置和基础样式整段从 `pages/login.html` 复制**，不要自己改写。其中要点：
  - Tailwind 必须 `corePlugins: { preflight: false }`，否则会把 Element Plus 按钮背景变透明。
  - 页面自带的极简重置：`*, ::before, ::after { box-sizing: border-box; border: 0 solid #E2E8F0; }`，以及标题、段落、列表外边距清零。因此 Tailwind 的 `border` 类可以直接用。
  - `#app` 上加 `v-cloak`，避免加载时露出模板。
- 应用挂载固定写法：

  ```js
  const app = Vue.createApp({ setup() { /* ... */ } });
  app.use(ElementPlus, { locale: ElementPlusLocaleZhCn });
  for (const [name, comp] of Object.entries(ElementPlusIconsVue)) app.component(name, comp);
  app.mount('#app');
  ```

- 用组合式 API：`const { ref, reactive, computed, watch, nextTick } = Vue;`。
- 页面间跳转用相对路径 `<a href="xxx.html">`；需要路由时只能用 hash 模式。

## 2. 在 HTML 里直接写 Vue 模板的规矩

模板写在 HTML 里，由浏览器先解析，所以：

- 组件名用短横线写法：`<el-input>`、`<el-form-item>`；图标同样：`<shopping-bag>`、`<circle-check>`、`<arrow-left>`。
- **组件标签不能自闭合**，写 `<el-input></el-input>`，不能写 `<el-input />`。
- 属性名用短横线：`model-value`、`input-style`、`prefix-icon`。
- **图标名与原生 HTML 标签重名时不要用标签写法**（如 `Select` 会变成原生 `<select>`，`Link`、`Menu`、`Search` 等同理有风险）。改用别的图标，或在 `setup` 里返回 `icons: ElementPlusIconsVue`，然后写 `<el-icon><component :is="icons.Search"></component></el-icon>` 或 `:prefix-icon="icons.Search"`。
- SVG 里的 `<path>`、`<circle>` 也要写闭合标签。
- 不用 `v-html`。需要“文字 + 链接”时，拆成文本和 `el-link`。

## 3. 设计语言

整体风格：极简、清爽、偏工作台；蓝色主色，白色内容面，浅灰蓝页面底色。不用渐变铺底、emoji 图标、左侧色条卡片等装饰。

### 颜色

| 用途 | 值 | Tailwind 类 |
|---|---|---|
| 主色（按钮、链接、聚焦） | `#2563EB` | `primary-600` |
| 主色悬停 | `#1D4ED8` | `primary-700` |
| 品牌面（深蓝侧栏、介绍区） | `#1E40AF` | `primary-800` |
| 选中、浅色强调 | `#EFF6FF` / `#DBEAFE` | `primary-50` / `primary-100` |
| 正文 | `#0F172A` | `ink` |
| 次要文字 | `#475569` | `muted` |
| 说明、辅助文字 | `#64748B` | `subtle` |
| 分割线、卡片边框 | `#E2E8F0` | `line`（默认边框色） |
| 输入框边框 | `#CBD5E1` | `field` |
| 页面底色 | `#F5F7FB` | `canvas` |
| 成功 | `#15803D` | `success` |
| 错误 | `#DC2626` | Element Plus `danger` |
| 警告文字 | `#B45309` | `warning` |

- Element Plus 主题全部通过 `:root` 上的 `--el-color-*` 变量覆盖，**不要直接改组件内部样式**。错误色已加深为 `#DC2626`，`el-alert` 错误文字用 `#B91C1C`，都是为了达到 4.5:1 对比度。
- 头像底色按人区分，用浅底深字的组合：`primary-100/800`、`teal-100/800`、`amber-100/800`、`violet-100/800`。

### 字体与字号

- 标题：`font-display`（Poppins + Noto Sans SC）；正文：`font-sans`（Open Sans + Noto Sans SC）。
- 页面主标题 28px / 700；区块标题 15–16px / 600；正文与输入 15px；说明文字 13px；最小 12px（只用于标签、时间等）。
- 中文行高约 1.5–1.7（`leading-relaxed`）。

### 尺寸、圆角、间距

- 表单控件统一 `size="large"`，高 48px（`--el-component-size-large: 48px`）。
- 圆角：输入框和按钮 10px（`--el-border-radius-base`）、卡片 16px（`rounded-2xl`）、小卡片 12px（`rounded-xl`）、头像圆形。
- 间距以 4 的倍数为主：表单项之间 18px（Element Plus 默认），区块之间 28–32px，卡片内边距 24px。
- 卡片：白底 + `border`（`#E2E8F0`），一般不加阴影；只有浮在深色背景上的展示卡片才用阴影。

### 布局

- 登录、注册类页面：左侧深蓝介绍区（`lg` 以上显示，宽 46%）+ 右侧表单区（最宽 420px，居中）。
- 应用内页面（聊天、好友、商城等）统一使用 `pages/chat.html` 的**应用外壳**，整段复制：
  - 左侧深蓝导航栏：消息（未读总数角标，不含免打扰会话）/ 联系人（好友申请角标）/ 商城 / 收藏，底部依次是“显示尺寸”（全屏图标，点击弹出尺寸选择）、“设置”（齿轮图标，直接跳到 `profile.html#general`，设置页上显示为当前页）和头像菜单（在线状态：在线、忙碌、离开、隐身；个人资料；退出登录）。当前页的导航项加 `aria-current="page"`。
  - **显示尺寸**：导航栏的“显示尺寸”入口和设置页“通用”分区都提供 4 个预设：铺满浏览器、大 1440×900、标准 1280×800（默认）、紧凑 1100×720。浏览器宽度 ≥ 1024px 时，应用窗口在浅灰蓝背景上居中显示（圆角 16px + 阴影），浏览器比预设小时按浏览器尺寸收缩；小于 1024px 时始终铺满。选择结果存在 `localStorage` 的 `imMall.windowSize`，所有应用内页面共用。
  - 小屏（< 768px）时列表和详情只显示一个，详情头部有返回按钮；不出现横向滚动。
- **侧边面板、通话界面、图片预览等浮层都放在应用窗口容器（`#app-window`，`relative`）内部**，用 `absolute` 定位并在容器内滑出 / 覆盖，不使用会挂到 `body`、按浏览器视口定位的 `el-drawer` / `el-dialog`。会话详情类面板放在消息区（`main`，`relative`）右侧，宽 360px，小屏铺满。下拉菜单、气泡弹层（`el-dropdown` / `el-popover` / `el-popconfirm`）和轻提示（`ElMessage`）跟随触发元素或在顶部出现，可以照常使用。
- 列表项和消息支持右键菜单（`el-dropdown trigger="contextmenu"`），同时必须提供键盘可达的替代入口：消息有悬停 / 聚焦时出现的“回复 / 更多”按钮，会话的置顶、免打扰等在详情面板里有开关。
- 演示状态切换放在右下角“原型状态”按钮的弹层里，并注明“不属于产品界面”。
- 断点用 Tailwind 默认：`sm` 640、`md` 768、`lg` 1024、`xl` 1280。

### 组件选用

- 优先用 Element Plus 组件：表单 `el-form` / `el-input` / `el-button`，提示 `el-alert` / `ElMessage`，弹窗 `el-dialog`，列表空状态 `el-empty`，标签 `el-tag`，徽标 `el-badge`，头像 `el-avatar`，下拉 `el-dropdown`，分页 `el-pagination`。
- Element Plus 没有的、偏展示的部分（聊天气泡、会话卡片、演示账号卡片）用原生元素 + Tailwind 写，但必须是真实的 `<button>` / `<a>`。
- 图标只用 `@element-plus/icons-vue` 或内联描边 SVG，不用 emoji。

### 文案

- 全中文，语气简短直接。错误提示说清楚原因和怎么办，如“该邮箱已注册，直接登录”。
- 不编造统计数字或营销语；缺少的真实数据用 `[待定]` 占位。
- 演示数据用 PRD 里的演示账号（Alice、Bob、Carol、Dave）和合理的聊天内容。

## 4. 交互与表单验证（保持简单）

本项目只用于 UI 展示，**不追求完整的业务规则**：

- **每个表单只做 1～2 种有代表性的验证**，通常是“必填” + 一种格式或长度（如邮箱格式）。不要把 PRD 里的所有规则（长度区间、字符集、次数上限等）都实现一遍。
- 想展示更多错误样式时，直接在 `pages/auth-states.html` 这类状态页里静态画出来（`el-form-item` 的 `error` 属性），不用写逻辑。
- 后端返回的结果用 `setTimeout` 模拟 0.5～0.8 秒延迟，只模拟 1～2 个典型分支（一个成功、一个失败）；模拟规则写进 `index.html` 的“本地模拟规则”。
- 提交按钮要有 `loading` 状态；成功提示用 `ElMessage` 或 `el-alert`，并注明“静态原型，不会跳转”，或直接跳到对应的原型页面。
- 数据写死在 `setup` 里，不发网络请求。`localStorage` 只用于界面偏好：显示尺寸 `imMall.windowSize`、发送快捷键 `imMall.sendMode`（消息页与个人资料页“通用”共用），读写都要包在 `try/catch` 里，读不到时用默认值。
- 聊天输入区以 `pages/chat.html` 为准：上方工具栏（表情、截图、文件、图片、@ 成员、分享商品、语音消息、AI 助手，右侧聊天记录），中间是固定高度的无边框输入框，底部左侧是快捷键提示，右侧是“发送 + 下拉箭头”的拆分按钮（可切换 Enter / Ctrl + Enter 发送）。每个工具都要有可见的结果：选图片、文件用本地文件选择器并生成对应消息，语音有录音条，商品有选择弹层，浏览器做不到的（如截图）给出操作提示。
- “表单只验证 1～2 种”只针对表单校验规则；功能和界面状态本身要做全。
- 处理 Enter 时：先判断当前发送方式，再 `preventDefault`；输入法组字中（`isComposing` 或 `keyCode === 229`）不发送；按住不放的重复按键（`e.repeat`）不发送。

## 5. 可访问性底线

- 文字对比度不低于 4.5:1（大字 3:1）；灰色说明文字最浅用 `subtle`（`#64748B`）。
- 可点击元素必须是 `<button>` / `<a>` / Element Plus 组件，点击区域不小于 44×44。
- 只有图标的按钮必须加 `aria-label`；装饰性 SVG 加 `aria-hidden="true"`。
- 保留键盘焦点样式（页面基础样式里已有 `:focus-visible`）。
- 每页都有一个 `<h1>`；`<html lang="zh-CN">`；`<title>` 写成“页面名 · IM Mall”。
- 动画遵守 `prefers-reduced-motion`（页面基础样式里已有）。

## 6. 新增页面的步骤

1. 复制 `pages/login.html` 的 `<head>` 整段和末尾的挂载代码，改 `<title>`；应用内页面再从 `pages/chat.html` 复制应用外壳（导航栏、显示尺寸设置、窗口容器）。
2. 按上面的设计语言写页面，复杂表单只验证 1～2 种。
3. 在 `index.html` 的 `groups` 里登记页面（分组、名称、说明），并从“待设计”列表里移除对应项；有模拟规则的写进“本地模拟规则”。
4. 交付前自查：模板无自闭合组件标签、无与原生标签重名的图标标签；手机宽度（375px）不出现横向滚动；用 `node --check` 检查内联脚本语法。

## 7. 移动端（`mobile/`）

移动端原型与上面的 PC 端分开，使用自己的设计语言，**以 `mobile/messages.html` 为准**；颜色、字号、尺寸、组件规格汇总在 `mobile/样式规范.md`（新增或修改样式时同步更新）；功能模块与 PC 端一一对应（以 P7 PRD 第 3 节为准），布局按手机习惯重新设计，不照搬 PC 端组件。

- `<head>`、主题变量和“移动端外壳”样式整段从 `mobile/messages.html` 复制：电脑上（≥ 640px）显示 390 × 844 的手机框（状态栏、Home 指示条），手机上铺满屏幕。
- 所有浮层放在 `#phone` 内部：底部操作面板（`sheet` 过渡 + `.sheet-btn`）、居中确认框、从右侧推入的二级页面（`.below-status absolute inset-x-0 bottom-0`）、页内轻提示（`toastText`，不用 `ElMessage`）。底部浮层末尾放 `<div class="safe-space"></div>` 留出 Home 指示条的位置。
- 底部 4 个标签：消息、联系人、收藏、我的；聊天、群资料、通知、商城等是没有标签栏的全屏页面，左上角返回。
- 列表项、消息、收藏卡片支持长按（450 毫秒，手指移动超过 8px 取消；电脑上右键），打开底部操作面板。
- 图标用 `m-icon` 组件（24 × 24 描边 SVG，`ICONS` 与 `MIcon` 的定义从 `mobile/chat.html` 复制，`app.component('m-icon', MIcon)` 注册），不用 emoji。
- 分段切换（如“好友 / 群聊”“收到的 / 发出的”）用 `el-segmented`（`block size="large"`，自带滑动动画），配色只通过 `--el-segmented-*` 变量调成浅灰底 + 白色选中块，写法见 `mobile/contacts.html` 的 `.seg`。
- 页面用 `?c=`、`?u=`、`?state=` 等查询参数切换演示数据和状态；“原型状态”按钮在手机宽度下只显示图标。
