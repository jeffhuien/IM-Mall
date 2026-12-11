// 页面的组件测试（React Native Testing Library）。store 与工具函数的单元测试用 vitest（test/*.test.ts），见 package.json 的 test 脚本。

// apps/mobile 实际解析到的 react：装了商城时在 apps/mobile/node_modules，没装时（CI）提升到根目录。
const react = require("node:path").dirname(require.resolve("react/package.json"));

module.exports = {
  preset: "jest-expo",
  testTimeout: 20_000,
  // 删掉手机上没有的 API，见 test/setup.ts。
  setupFiles: ["<rootDir>/test/setup.ts"],
  testMatch: ["<rootDir>/test/ui/**/*.test.tsx"],
  // monorepo 里根目录（商城用）和 apps/mobile 的 react 版本可能不同，测试库和渲染器各自带了一份；
  // 统一指向 apps/mobile 用的那份 react，否则出现多份 React，更新不在 act 内。
  moduleNameMapper: {
    // 根布局引入的 global.css 由 Metro 处理，jest 读不了，换成空模块。
    "\\.css$": "<rootDir>/test/ui/emptyStyle.js",
    "^react$": react,
    "^react/(.*)$": `${react}/$1`,
  },
};
