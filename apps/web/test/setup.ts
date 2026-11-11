import * as ElementPlusIconsVue from "@element-plus/icons-vue";
import { config } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach } from "vitest";

// 与 main.ts 相同：全局注册全部图标，页面模板里直接写 <arrow-left></arrow-left>。
config.global.components = { ...ElementPlusIconsVue, LinkIcon: ElementPlusIconsVue.Link };

// 每个测试一个新的 pinia，store 状态不在测试之间残留；mount 时与测试传入的插件（如 router）合并。
beforeEach(() => {
  const pinia = createPinia();
  setActivePinia(pinia);
  config.global.plugins = [pinia];
});
