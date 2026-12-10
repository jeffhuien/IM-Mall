// 手机上的 JS 引擎 Hermes 缺少的内置方法。单元测试跑在 Node 上，用到缺失的方法时测试仍会通过，只有真机上报错。
// 根布局最先引入本文件。
/* oxlint-disable no-extend-native -- 补内置方法就是本文件的用途 */

function toSorted<T>(this: T[], compare?: (a: T, b: T) => number): T[] {
  // oxlint-disable-next-line unicorn/no-array-sort -- 排的是副本
  return [...this].sort(compare);
}

// 没有 toSorted：会话、好友、草稿、@提及的排序都用到它。
if (!Array.prototype.toSorted) Object.defineProperty(Array.prototype, "toSorted", { configurable: true, writable: true, value: toSorted });
