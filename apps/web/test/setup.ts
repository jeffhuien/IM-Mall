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

// jsdom 的 <img> 没有 loading 属性；el-image 据此判断浏览器不支持原生懒加载，改用 IntersectionObserver
// （jsdom 也没有），图片永远不加载。补上这个属性，与现代浏览器一致：直接设置 src，由浏览器懒加载。
if (!("loading" in HTMLImageElement.prototype)) {
  Object.defineProperty(HTMLImageElement.prototype, "loading", { value: "auto", writable: true, configurable: true });
}
