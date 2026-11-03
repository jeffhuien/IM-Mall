// 切换 html.dark 类，UnoCSS 的 dark: 变体与 Element Plus 暗色主题都依据该类生效。
// disableTransition 默认为 true：切换瞬间注入 *{transition:none!important} 禁用全页过渡，
// 会让主题切换按钮等依赖 dark: 变体的过渡动画失效，因此关闭。
export const isDark = useDark({ disableTransition: false });
export const toggleDark = useToggle(isDark);
