import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, request } from "../src/api/http";

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("request", () => {
  it("在路径前加 /api 并返回 JSON 响应体", async () => {
    const fetchMock = stubFetch(Response.json({ status: "ok" }));

    await expect(request<{ status: string }>("/health")).resolves.toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledWith("/api/health", expect.any(Object));
  });

  it("把统一错误结构解析为 ApiError", async () => {
    stubFetch(Response.json({ error: { code: "not_found", message: "会话不存在" } }, { status: 404 }));

    const error = await request("/conversations/1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: "not_found", message: "会话不存在" });
  });

  it("响应体不是 JSON 时回退到通用错误码", async () => {
    stubFetch(new Response("Bad Gateway", { status: 502 }));

    await expect(request("/health")).rejects.toMatchObject({ status: 502, code: "http_error" });
  });
});
