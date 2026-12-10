// 手机上的 JS 引擎 Hermes 缺少的内置方法。根布局最先引入本文件。
//
// 核对版本：Hermes 260318099.0.5（React Native 0.88.2 自带，见 react-native/sdks/hermes-engine/version.properties）。
// 升级 React Native 后要重新核对本文件和 test/removeMissingInHermes.ts：编译或查阅对应 tag（hermes-v<版本>）的源码，
// 内置方法在 lib/VM/JSLib，Android 的 Intl 在 lib/VM/JSLib/Intl.cpp，全局对象还要看 React Native 和 Expo 补了哪些。
//
// 已确认支持：Array 的 at、flatMap、toReversed、toSpliced、with；String 的 at、replaceAll、localeCompare；
// Date 的 toLocaleTimeString；Intl.Collator；URL 的 origin（URL 由 Expo 补齐）。
// 其中 Intl 的排序和时间格式由 Android 系统提供，是否和 Web 端一致只能在真机上看（docs/PRD/P7-真机验收清单.md）。
// 已确认缺失：Array.prototype.toSorted（本文件补齐）；crypto（业务代码不使用）。其余缺失项见测试里的清单。
//
// 单元测试跑在 Node 上，所以测试开始前会先删掉缺失项（test/setup.ts），用到它们的代码在测试里就报错。
/* oxlint-disable no-extend-native -- 补内置方法就是本文件的用途 */

function toSorted<T>(this: T[], compare?: (a: T, b: T) => number): T[] {
  // oxlint-disable-next-line unicorn/no-array-sort -- 排的是副本
  return [...this].sort(compare);
}

// 没有 toSorted：会话、好友、草稿、@提及的排序都用到它。
if (!Array.prototype.toSorted) Object.defineProperty(Array.prototype, "toSorted", { configurable: true, writable: true, value: toSorted });
