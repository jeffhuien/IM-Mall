import { defineConfig } from "vitest/config";

// 只测不依赖原生模块的逻辑（地址解析、store 等）；用到 expo 模块的地方在测试里 mock。
export default defineConfig({
  test: {
    environment: "node",
    // test/ui 下是页面的组件测试，由 jest 运行（jest.config.js）。
    include: ["test/*.test.ts"],
  },
});
