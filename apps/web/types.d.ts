// 路由 meta 的集中声明。顶部必须有 import（或 export）让文件成为模块，
// 否则 declare module "vue-router" 会被当成“重新声明整个模块”，覆盖 createRouter 等导出。
// oxlint-disable-next-line import/no-unassigned-import -- 只为把文件标记为模块
import "vue-router";

declare module "vue-router" {
  interface RouteMeta {
    /** 无需登录即可访问，用 definePage({ meta: { public: true } }) 标记。 */
    public?: boolean;
    /** 只给未登录用户看（登录、注册）：已登录时跳转到 redirect 或首页。 */
    guestOnly?: boolean;
    /** 切换路由时保留页面状态：普通页面用 KeepAlive 缓存组件实例。 */
    keepAlive?: boolean;
    /** 页面里有 iframe：配合 keepAlive 时由 App.vue 常驻挂载、只切换显隐，不能用 KeepAlive（会把 iframe 移出文档并重新加载）。 */
    iframe?: boolean;
  }
}
