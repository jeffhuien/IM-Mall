import * as ElementPlusIconsVue from "@element-plus/icons-vue";
import type { Component } from "vue";

// 各页面共用的界面小工具（取自 ui-design 原型里每页都有的 toast 与 icons）。

/** 按名字取 Element Plus 图标，模板里写 <component :is="icons[n.icon]">。 */
export const icons: Record<string, Component> = ElementPlusIconsVue;

export type ToastType = "success" | "warning" | "info" | "error";

/** 轻提示：相同内容合并显示。 */
export function toast(message: string, type: ToastType = "info") {
  ElMessage({ message, type, grouping: true });
}
