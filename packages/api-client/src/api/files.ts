// 文件上传（docs/design/P2-01 4.1、5.1 节）：先向 API 申请预签名表单，再由浏览器直传 MinIO，文件内容不经过 API。
import { get, post } from "../http";
import type { FileUrl, UploadForm, UploadRequest, UploadTicket } from "../types";

/** 申请上传，返回 fileId 与直传 MinIO 的表单。 */
export const createUpload = (input: UploadRequest) => post<UploadTicket>("/v1/uploads", input);

/** 消息里的 file.url 过期或加载失败时重新获取下载地址；不是会话成员时抛 ApiError（404000）。 */
export const getFileUrl = (fileId: string) => get<FileUrl>("/v1/files/" + encodeURIComponent(fileId) + "/url");

/** MinIO 拒绝上传（大小、类型或对象名与凭证不符，或凭证已过期）。status 为 MinIO 返回的 HTTP 状态码。 */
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
 * 按申请得到的表单直传 MinIO。fields 原样加入，file 必须最后加入（S3 协议要求）。
 * 用 XMLHttpRequest 而不是 fetch / axios 实例：要上传进度，且这个请求不能带 Authorization 头。
 */
export function uploadToStorage(form: UploadForm, file: Blob, onProgress?: (loaded: number, total: number) => void): Promise<void> {
  const body = new FormData();
  for (const [name, value] of Object.entries(form.fields)) body.append(name, value);
  body.append("file", file);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", form.url);
    if (onProgress) xhr.upload.addEventListener("progress", event => event.lengthComputable && onProgress(event.loaded, event.total));
    xhr.addEventListener("load", () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new StorageUploadError(xhr.status, xhr.responseText))));
    xhr.addEventListener("error", () => reject(new StorageUploadError(0, "")));
    xhr.send(body);
  });
}
