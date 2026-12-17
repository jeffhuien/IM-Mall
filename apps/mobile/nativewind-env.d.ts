/// <reference types="nativewind/types" />

// 根布局引入 global.css。expo-env.d.ts 里有这条声明，但它不提交，CI 上没有。
declare module "*.css" {}
