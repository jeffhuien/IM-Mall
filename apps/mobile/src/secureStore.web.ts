// 浏览器版：和 Web 端（apps/web）一样存 sessionStorage，按标签页隔离，两个标签页可以登录不同账号。
export const getItemAsync = async (key: string) => sessionStorage.getItem(key);
export const setItemAsync = async (key: string, value: string) => sessionStorage.setItem(key, value);
export const deleteItemAsync = async (key: string) => sessionStorage.removeItem(key);
