import * as ElementPlusIconsVue from "@element-plus/icons-vue";
import { config } from "@vue/test-utils";

// 与 main.ts 相同：全局注册全部图标，页面模板里直接写 <arrow-left></arrow-left>。
config.global.components = { ...ElementPlusIconsVue, LinkIcon: ElementPlusIconsVue.Link };
