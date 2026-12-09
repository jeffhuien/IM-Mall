// 页面的组件测试（React Native Testing Library）。store 与工具函数的单元测试用 vitest（test/*.test.ts），见 package.json 的 test 脚本。
module.exports = {
  preset: "jest-expo",
  testTimeout: 20_000,
  testMatch: ["<rootDir>/test/ui/**/*.test.tsx"],
  // monorepo 里根目录（商城用）和 apps/mobile 的 react 版本不同，测试库和渲染器各自带了一份；
  // 统一指向 apps/mobile 自己的 react，否则出现多份 React，更新不在 act 内。
  moduleNameMapper: {
    "^react$": "<rootDir>/node_modules/react",
    "^react/(.*)$": "<rootDir>/node_modules/react/$1",
  },
};
