import { defineConfig } from "vitest/config";

// 只测不依赖原生模块的逻辑（地址解析、store 等）；用到 expo 模块的地方在测试里 mock。
export default defineConfig({
  test: {
    environment: "node",
    // 删掉手机上没有的 API，见 test/setup.ts。
    setupFiles: ["./test/setup.ts"],
    // test/ui 下是页面的组件测试，由 jest 运行（jest.config.js）。
    include: ["test/*.test.ts"],
  },
});
