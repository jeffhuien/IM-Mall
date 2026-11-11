import { defineConfig } from "vitest/config";

// 使用 node 环境：这个包必须能在没有 DOM 的环境中运行；测试中通过 setupApi 注入假 fetch。
export default defineConfig({
  test: {
    environment: "node",
  },
});
