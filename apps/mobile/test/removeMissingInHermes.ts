// 测试跑在 Node 上，这里删掉手机上没有的内置方法和全局对象，让用到它们的代码在测试里就报错。
// 清单对应的版本和核对方法见 src/polyfills.ts 文件头。React Native 和 Expo 在手机上补齐的全局对象（fetch、URL 等）不删。
// Buffer、MessagePort 手机上也没有，但测试框架和依赖的 Node 版实现要用，删不掉，由根目录 .oxlintrc.json 的规则拦截。

const typedArrayPrototype: object = Object.getPrototypeOf(Uint8Array.prototype);
// Android 上的 Intl 只有 Collator、DateTimeFormat、NumberFormat 和 getCanonicalLocales。
const androidIntl = new Set(["Collator", "DateTimeFormat", "NumberFormat", "getCanonicalLocales"]);

export const missingInHermes: [target: object, names: string[]][] = [
  // 全局对象
  [globalThis, ["crypto", "Crypto", "CryptoKey", "SubtleCrypto", "localStorage", "sessionStorage", "Storage"]],
  [globalThis, ["BroadcastChannel", "MessageChannel", "MessageEvent", "CloseEvent", "ErrorEvent", "Navigator"]],
  [globalThis, ["Atomics", "SharedArrayBuffer", "WebAssembly", "Float16Array", "Temporal", "URLPattern", "QuotaExceededError"]],
  [globalThis, ["CompressionStream", "DecompressionStream", "SuppressedError", "DisposableStack", "AsyncDisposableStack"]],
  // 内置方法
  [Array, ["fromAsync"]],
  [Array.prototype, ["toSorted"]],
  [typedArrayPrototype, ["toReversed", "toSorted", "with"]],
  [ArrayBuffer.prototype, ["maxByteLength", "resizable", "resize", "transfer", "transferToFixedLength"]],
  [Uint8Array, ["fromBase64", "fromHex"]],
  [Uint8Array.prototype, ["toBase64", "toHex", "setFromBase64", "setFromHex"]],
  [DataView.prototype, ["getFloat16", "setFloat16"]],
  [Map.prototype, ["getOrInsert", "getOrInsertComputed"]],
  [WeakMap.prototype, ["getOrInsert", "getOrInsertComputed"]],
  [(globalThis as { Iterator?: object }).Iterator ?? {}, ["concat"]],
  [String.prototype, ["anchor", "big", "blink", "bold", "fixed", "fontcolor", "fontsize", "italics", "link", "small", "strike", "sub", "sup"]],
  [RegExp, ["escape"]],
  [RegExp.prototype, ["unicodeSets", "compile"]],
  [JSON, ["rawJSON", "isRawJSON"]],
  [Math, ["f16round"]],
  [Date.prototype, ["toTemporalInstant"]],
  [Intl, Object.getOwnPropertyNames(Intl).filter(name => !androidIntl.has(name))],
  [Intl.DateTimeFormat.prototype, ["formatRange", "formatRangeToParts"]],
  [Intl.NumberFormat.prototype, ["formatRange", "formatRangeToParts"]],
];

for (const [target, names] of missingInHermes) {
  for (const name of names) Reflect.deleteProperty(target, name);
}
