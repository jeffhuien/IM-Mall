import { defineConfig } from "vitest/config";

// 使用 node 环境：im-core 必须能在没有 DOM 的环境中运行；测试中通过参数注入 fetch。
export default defineConfig({
  test: {
    environment: "node",
  },
});
