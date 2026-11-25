// 文件上传（docs/design/P2-01 4.1、5.1 节）：先向 API 申请预签名地址，再由浏览器直传对象存储（MinIO 或 R2），文件内容不经过 API。
import { get, post } from "../http";
import type { FileUrl, UploadForm, UploadRequest, UploadTicket } from "../types";

/** 申请上传，返回 fileId 与直传对象存储的预签名地址。 */
export const createUpload = (input: UploadRequest) => post<UploadTicket>("/v1/uploads", input);

/** 消息里的 file.url 过期或加载失败时重新获取下载地址；不是会话成员时抛 ApiError（404000）。 */
export const getFileUrl = (fileId: string) => get<FileUrl>("/v1/files/" + encodeURIComponent(fileId) + "/url");

/** 存储端拒绝上传（大小、类型或对象名与签名不符，或地址已过期）。status 为存储端返回的 HTTP 状态码，0 表示网络或跨域失败。 */
export class StorageUploadError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`上传失败（HTTP ${status}）`);
    this.name = "StorageUploadError";
  }
}

/**
 * 按申请得到的地址直传对象存储：PUT，带上 headers，请求体就是文件本身（不是表单）。
 * 签名限定了大小，file 必须是申请时声明大小的那个文件；Content-Length 由浏览器按文件大小设置。
 * 用 XMLHttpRequest 而不是 fetch / axios 实例：要上传进度，且这个请求不能带 Authorization 头。
 */
export function uploadToStorage(form: UploadForm, file: Blob, onProgress?: (loaded: number, total: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(form.method, form.url);
    for (const [name, value] of Object.entries(form.headers)) xhr.setRequestHeader(name, value);
    if (onProgress) xhr.upload.addEventListener("progress", event => event.lengthComputable && onProgress(event.loaded, event.total));
    xhr.addEventListener("load", () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new StorageUploadError(xhr.status, xhr.responseText))));
    xhr.addEventListener("error", () => reject(new StorageUploadError(0, "")));
    xhr.send(file);
  });
}
