// 令牌和用户资料的本机存储。手机上是 expo-secure-store；浏览器里没有它，Metro 改用 secureStore.web.ts。
export { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
