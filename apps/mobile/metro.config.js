const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

// inlineRem 必须是 16：原生端默认 1rem = 14，p-4 会变成 14，和设计稿对不上。
module.exports = withNativeWind(getDefaultConfig(__dirname), { input: "./global.css", inlineRem: 16 });
