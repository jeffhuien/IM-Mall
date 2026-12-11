// NativeWind v4 的官方配置：JSX 经过它，className 才会变成样式。
module.exports = function (api) {
  api.cache(true);
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }], "nativewind/babel"],
  };
};
