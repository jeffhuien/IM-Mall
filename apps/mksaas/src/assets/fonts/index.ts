/**
 * 生产部署字体：不使用 next/font/google。
 *
 * 模板原本在构建时从 fonts.googleapis.com 下载字体；部署服务器无法稳定访问
 * Google Fonts，会导致 next build 失败。这里改用系统字体栈，变量定义在
 * src/styles/globals.css 的 :root 中，保证构建离线可完成。
 */
export const fontNotoSans = { className: 'font-sans', variable: '' };
export const fontNotoSerif = { variable: '' };
export const fontNotoSansMono = { variable: '' };
export const fontBricolageGrotesque = { variable: '' };
