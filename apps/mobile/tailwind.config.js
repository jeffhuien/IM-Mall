// NativeWind v4 用 Tailwind CSS 3（商城用的是 4，互不影响）。颜色、圆角、字号都来自 src/tokens.ts，这里不写数值。
const { colors, font, radius } = require("./src/tokens.ts");

const px = value => `${value}px`;

/** @type {import("tailwindcss").Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  // 应用固定浅色。默认的 "media" 在浏览器里启动时报错（Cannot manually set color scheme）。
  darkMode: "class",
  theme: {
    extend: {
      colors,
      borderRadius: Object.fromEntries(Object.entries(radius).map(([name, value]) => [name, px(value)])),
      // text-body 这类类名同时带上行高和字重。
      fontSize: Object.fromEntries(Object.entries(font).map(([name, [size, lineHeight, fontWeight]]) => [name, [px(size), { lineHeight: px(lineHeight), fontWeight }]])),
    },
  },
};
