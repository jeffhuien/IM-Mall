// “收藏”标签与详情的组件测试：接口（api-client）和剪贴板用假的，验证显示、交互和调用参数。
import { ApiError, ErrorCode, type Favorite, type FavoritePage } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { StatusBar } from "expo-status-bar";
import { Linking } from "react-native";
import FavoritesTab from "../../app/(tabs)/favorites";

/** 页面注册的“进入页面时执行”的回调，用来模拟切走再切回来。 */
const mockFocusEffects = new Set<() => void>();
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => {
    const { useEffect } = jest.requireActual("react");
    useEffect(() => {
      mockFocusEffects.add(effect);
      effect();
      return () => void mockFocusEffects.delete(effect);
    }, [effect]);
  },
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listFavorites: jest.fn(),
  getFavoriteSummary: jest.fn(),
  getFavorite: jest.fn(),
  markFavoriteUsed: jest.fn(),
  deleteFavorites: jest.fn(),
  createFavoriteTag: jest.fn(),
  deleteFavoriteTag: jest.fn(),
  setFavoriteTag: jest.fn(),
  createNote: jest.fn(),
  updateNote: jest.fn(),
}));

const listFavorites = jest.mocked(api.listFavorites);
const getFavoriteSummary = jest.mocked(api.getFavoriteSummary);
const getFavorite = jest.mocked(api.getFavorite);
const markFavoriteUsed = jest.mocked(api.markFavoriteUsed);
const deleteFavorites = jest.mocked(api.deleteFavorites);
const createFavoriteTag = jest.mocked(api.createFavoriteTag);
const deleteFavoriteTag = jest.mocked(api.deleteFavoriteTag);
const setFavoriteTag = jest.mocked(api.setFavoriteTag);
const createNote = jest.mocked(api.createNote);
const updateNote = jest.mocked(api.updateNote);
const setClipboard = jest.mocked(Clipboard.setStringAsync);
const openURL = jest.spyOn(Linking, "openURL");

const favorite = (id: string, extra: Partial<Favorite> = {}): Favorite => ({
  id,
  type: "text",
  title: `标题 ${id}`,
  content: `内容 ${id}`,
  source: "周末爬山 · Bob",
  messageId: `m-${id}`,
  tag: null,
  file: null,
  recalled: false,
  createdAt: new Date(2020, 0, 2, 9, 5).toISOString(),
  usedAt: new Date(2020, 0, 2, 9, 5).toISOString(),
  ...extra,
});
const file = (name: string, extra: Partial<NonNullable<Favorite["file"]>> = {}) =>
  ({ id: "f1", name, size: 2048, url: `https://s3/${name}`, thumbnailUrl: null, urlExpiresAt: null, width: null, height: null, ...extra }) as NonNullable<Favorite["file"]>;

const text = favorite("t", { content: "周六八点出发" });
const link = favorite("l", { type: "link", title: "example.com/a", content: "https://example.com/a" });
const image = favorite("i", { type: "image", title: "山顶.jpg", content: "", file: file("peak.jpg", { thumbnailUrl: "https://s3/thumb.jpg" }) });
const doc = favorite("f", { type: "file", title: "路线.pdf", content: "", file: file("route.pdf") });
const note = favorite("n", { type: "note", title: "装备清单", content: "水、帽子", source: "我的笔记", messageId: null });
const recalled = favorite("r", { title: "", content: null, recalled: true });
const all = [text, link, image, doc, note, recalled];

const page = (rows: Favorite[], nextCursor: string | null = null): FavoritePage => ({ rows, nextCursor, hasMore: nextCursor !== null });
const summary = {
  total: 6,
  types: [
    { type: "text" as const, count: 2 },
    { type: "image" as const, count: 1 },
  ],
  tags: [],
  usedBytes: 0,
  quotaBytes: 0,
  countLimit: 5000,
};
/** 列表参数：默认是“全部”、无标签、无关键词的第一页。 */
const params = (extra: object = {}) => ({ type: undefined, tagId: undefined, q: undefined, sort: "saved", cursor: null, limit: 20, ...extra });

beforeEach(() => {
  mockFocusEffects.clear();
  listFavorites.mockReset().mockResolvedValue(page(all));
  getFavoriteSummary.mockReset().mockResolvedValue(summary);
  getFavorite.mockReset().mockImplementation(async id => all.find(item => item.id === id)!);
  markFavoriteUsed.mockReset().mockResolvedValue(undefined);
  deleteFavorites.mockReset().mockImplementation(async ids => ids.length);
  createFavoriteTag.mockReset();
  deleteFavoriteTag.mockReset().mockResolvedValue(undefined);
  setFavoriteTag.mockReset().mockImplementation(async ids => ids.length);
  createNote.mockReset().mockResolvedValue(note);
  updateNote.mockReset();
  setClipboard.mockReset().mockResolvedValue(true);
  openURL.mockReset().mockResolvedValue(undefined);
});

const refocus = () => act(async () => mockFocusEffects.forEach(effect => effect()));
const open = async (title: string) => fireEvent.press(await screen.findByRole("button", { name: `查看收藏：${title}` }));
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

describe("收藏列表", () => {
  it("每条按类型显示内容、来源和收藏时间；分类显示数量", async () => {
    await render(<FavoritesTab />);
    expect(await screen.findByText("周六八点出发")).toBeTruthy();
    expect(screen.getByText("https://example.com/a")).toBeTruthy();
    expect(screen.getByTestId("favorite-thumbnail").props.source).toEqual({ uri: "https://s3/thumb.jpg" });
    expect(screen.getByText("路线.pdf")).toBeTruthy();
    expect(screen.getByText("2.0 KB")).toBeTruthy();
    expect(screen.getByText("装备清单")).toBeTruthy();
    expect(screen.getByText("水、帽子")).toBeTruthy();
    expect(screen.getByText("我的笔记 · 2020年1月2日 09:05")).toBeTruthy();
    expect(screen.getAllByText("周末爬山 · Bob · 2020年1月2日 09:05")).toHaveLength(5);
    for (const name of ["全部 6", "笔记 0", "文字 2", "图片 1", "文件 0", "链接 0"]) expect(screen.getByRole("tab", { name })).toBeTruthy();
    expect(listFavorites).toHaveBeenCalledWith(params());
  });

  it("点分类按类型请求", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    listFavorites.mockResolvedValue(page([image]));
    await fireEvent.press(screen.getByRole("tab", { name: "图片 1" }));
    expect(listFavorites).toHaveBeenLastCalledWith(params({ type: "image" }));
    await waitFor(() => expect(screen.queryByText("周六八点出发")).toBeNull());
    expect(screen.getByText("山顶.jpg")).toBeTruthy();

    await fireEvent.press(screen.getByRole("tab", { name: "全部 6" }));
    expect(listFavorites).toHaveBeenLastCalledWith(params());
  });

  it("停止输入后按关键词（去掉首尾空白）搜索，没有结果时提示", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    listFavorites.mockResolvedValue(page([]));
    await fireEvent.changeText(screen.getByLabelText("搜索收藏"), "帐");
    await fireEvent.changeText(screen.getByLabelText("搜索收藏"), " 帐篷 ");
    expect(await screen.findByText("没有找到与“帐篷”相关的收藏")).toBeTruthy();
    expect(listFavorites.mock.calls).toEqual([[params()], [params({ q: "帐篷" })]]);
  });

  it("滚到底部按游标加载更多；失败时保留已有的，点“加载更多”重试", async () => {
    listFavorites
      .mockResolvedValueOnce(page([text], "c1"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([text, link]));
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");

    await fireEvent(screen.getByTestId("favorite-list"), "endReached");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(screen.getByText("周六八点出发")).toBeTruthy();

    await press("加载更多");
    expect(await screen.findByText("https://example.com/a")).toBeTruthy();
    expect(listFavorites).toHaveBeenLastCalledWith(params({ cursor: "c1" }));
    // 两页重叠的那条只显示一次。
    expect(screen.getAllByText("周六八点出发")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("换分类后，之前那次请求的结果被丢弃", async () => {
    const first = Promise.withResolvers<FavoritePage>();
    listFavorites.mockReturnValueOnce(first.promise).mockResolvedValue(page([image]));
    await render(<FavoritesTab />);
    await fireEvent.press(screen.getByRole("tab", { name: "图片 1" }));
    await act(async () => first.resolve(page([text])));
    expect(screen.getByText("山顶.jpg")).toBeTruthy();
    expect(screen.queryByText("周六八点出发")).toBeNull();
  });

  it("没有收藏时显示空状态", async () => {
    listFavorites.mockResolvedValue(page([]));
    await render(<FavoritesTab />);
    expect(await screen.findByText("还没有收藏")).toBeTruthy();
  });

  it("加载失败显示原因，点“重试”再次请求", async () => {
    listFavorites.mockRejectedValueOnce(new ApiError(500, ErrorCode.INTERNAL_ERROR, "服务器开小差了", null, ""));
    await render(<FavoritesTab />);
    expect(await screen.findByText("服务器开小差了")).toBeTruthy();
    await press("重试");
    expect(await screen.findByText("周六八点出发")).toBeTruthy();
  });

  it("每次回到这个标签都重新加载", async () => {
    listFavorites.mockResolvedValueOnce(page([]));
    await render(<FavoritesTab />);
    await screen.findByText("还没有收藏");
    await refocus();
    expect(await screen.findByText("周六八点出发")).toBeTruthy();
    expect(getFavoriteSummary).toHaveBeenCalledTimes(2);
  });
});

describe("收藏详情", () => {
  it("文字：打开时记录使用并刷新，复制正文后提示“已复制”", async () => {
    await render(<FavoritesTab />);
    await open("标题 t");
    expect(screen.getByText("收藏详情")).toBeTruthy();
    expect(screen.getByText("周末爬山 · Bob")).toBeTruthy();
    expect(markFavoriteUsed).toHaveBeenCalledWith("t");
    expect(getFavorite).toHaveBeenCalledWith("t");

    await press("复制");
    expect(setClipboard).toHaveBeenCalledWith("周六八点出发");
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(markFavoriteUsed).toHaveBeenCalledTimes(2);

    await press("返回");
    expect(screen.queryByText("收藏详情")).toBeNull();
  });

  it("复制失败时提示", async () => {
    setClipboard.mockRejectedValue(new Error("denied"));
    await render(<FavoritesTab />);
    await open("装备清单");
    await press("更多操作");
    await press("复制");
    expect(setClipboard).toHaveBeenCalledWith("水、帽子");
    expect(await screen.findByText("复制失败")).toBeTruthy();
  });

  it("链接：用浏览器打开", async () => {
    await render(<FavoritesTab />);
    await open("example.com/a");
    await press("在浏览器中打开");
    expect(openURL).toHaveBeenCalledWith("https://example.com/a");
    expect(markFavoriteUsed).toHaveBeenCalledTimes(2);
  });

  it("不是 http、https 的链接不提供“打开链接”", async () => {
    const bad = favorite("bad", { type: "link", title: "坏链接", content: "javascript:alert(1)" });
    listFavorites.mockResolvedValue(page([bad]));
    getFavorite.mockResolvedValue(bad);
    await render(<FavoritesTab />);
    await open("坏链接");
    expect(screen.queryByRole("button", { name: "在浏览器中打开" })).toBeNull();
  });

  it("图片：用刷新后的地址显示，点击全屏看原图", async () => {
    getFavorite.mockResolvedValue({ ...image, file: file("fresh.jpg") });
    await render(<FavoritesTab />);
    await open("山顶.jpg");
    await waitFor(() => expect(screen.getByTestId("detail-image").props.source).toEqual({ uri: "https://s3/fresh.jpg" }));
    expect(screen.queryByTestId("full-image")).toBeNull();

    await fireEvent.press(screen.getByRole("imagebutton", { name: "查看原图" }));
    expect(screen.getByTestId("full-image").props.source).toEqual({ uri: "https://s3/fresh.jpg" });
    expect(markFavoriteUsed).toHaveBeenCalledTimes(2);
    await press("关闭");
    expect(screen.queryByTestId("full-image")).toBeNull();
  });

  it("文件：“下载”重新获取地址后用浏览器打开", async () => {
    await render(<FavoritesTab />);
    await open("路线.pdf");
    getFavorite.mockResolvedValue({ ...doc, file: file("route-v2.pdf") });
    await press("下载");
    await waitFor(() => expect(openURL).toHaveBeenCalledWith("https://s3/route-v2.pdf"));
    expect(markFavoriteUsed).toHaveBeenCalledTimes(2);
  });

  it("系统打不开文件时提示", async () => {
    openURL.mockRejectedValue(new Error("no app"));
    await render(<FavoritesTab />);
    await open("路线.pdf");
    await press("下载");
    expect(await screen.findByText("无法打开文件")).toBeTruthy();
  });

  it("已在别处删除：从列表移除并关闭详情，显示原因", async () => {
    getFavorite.mockRejectedValue(new ApiError(404, ErrorCode.NOT_FOUND, "收藏不存在", null, ""));
    await render(<FavoritesTab />);
    await open("标题 t");
    expect(await screen.findByText("收藏不存在")).toBeTruthy();
    expect(screen.queryByText("收藏详情")).toBeNull();
    expect(screen.queryByText("周六八点出发")).toBeNull();
    expect(getFavoriteSummary).toHaveBeenCalledTimes(2);
  });
});

describe("原消息已撤回", () => {
  it("列表和详情只显示撤回提示：没有任何查看内容的操作，不记录使用", async () => {
    listFavorites.mockResolvedValue(page([recalled]));
    await render(<FavoritesTab />);
    expect(await screen.findByText("原消息已撤回")).toBeTruthy();
    await open("原消息已撤回");
    expect(screen.getByText("内容已不能查看，可以删除这条收藏")).toBeTruthy();
    for (const name of ["复制", "在浏览器中打开", "下载"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(markFavoriteUsed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "删除收藏" })).toBeTruthy();
  });

  it("列表加载之后才撤回：打开详情后内容消失，列表同步更新", async () => {
    listFavorites.mockResolvedValue(page([text]));
    getFavorite.mockResolvedValue({ ...text, title: "", content: null, recalled: true });
    await render(<FavoritesTab />);
    await open("标题 t");
    expect(await screen.findByText("内容已不能查看，可以删除这条收藏")).toBeTruthy();
    expect(screen.queryByText("周六八点出发")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    await press("返回");
    expect(screen.getByRole("button", { name: "查看收藏：原消息已撤回" })).toBeTruthy();
  });

  it("详情打开期间撤回：点“下载”不会打开文件", async () => {
    await render(<FavoritesTab />);
    await open("路线.pdf");
    getFavorite.mockResolvedValue({ ...doc, title: "", content: null, file: null, recalled: true });
    await press("下载");
    expect(await screen.findByText("内容已不能查看，可以删除这条收藏")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("图片撤回后列表没有缩略图，长按菜单只能改标签和删除", async () => {
    listFavorites.mockResolvedValue(page([{ ...image, title: "", file: null, recalled: true }]));
    await render(<FavoritesTab />);
    await fireEvent(await screen.findByText("原消息已撤回"), "longPress");
    expect(screen.queryByTestId("favorite-thumbnail")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置标签" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
  });
});

describe("删除收藏", () => {
  it("长按删除：二次确认后调用接口，从列表移除，刷新数量", async () => {
    await render(<FavoritesTab />);
    await fireEvent(await screen.findByText("周六八点出发"), "longPress");
    await press("删除");
    expect(screen.getByText("删除这条收藏？删除后不可恢复，原消息不受影响。")).toBeTruthy();
    expect(deleteFavorites).not.toHaveBeenCalled();
    await press("删除");

    expect(deleteFavorites).toHaveBeenCalledWith(["t"]);
    expect(await screen.findByText("已删除 1 项收藏")).toBeTruthy();
    expect(screen.queryByText("周六八点出发")).toBeNull();
    expect(getFavoriteSummary).toHaveBeenCalledTimes(2);
  });

  it("长按菜单可以直接复制", async () => {
    await render(<FavoritesTab />);
    await fireEvent(await screen.findByText("周六八点出发"), "longPress");
    await press("复制");
    expect(setClipboard).toHaveBeenCalledWith("周六八点出发");
    expect(await screen.findByText("已复制")).toBeTruthy();
  });

  it("详情里删除：取消不删；确认后关闭详情并从列表移除", async () => {
    await render(<FavoritesTab />);
    await open("标题 t");
    await press("删除收藏");
    await press("取消");
    expect(deleteFavorites).not.toHaveBeenCalled();

    await press("删除收藏");
    await press("删除");
    expect(deleteFavorites).toHaveBeenCalledWith(["t"]);
    await waitFor(() => expect(screen.queryByText("收藏详情")).toBeNull());
    expect(screen.queryByText("周六八点出发")).toBeNull();
  });

  it("多选删除：勾选几条，二次确认后批量删除", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("选择");
    expect(screen.getByRole("button", { name: "删除所选" }).props.accessibilityState).toMatchObject({ disabled: true });

    await fireEvent.press(screen.getByRole("checkbox", { name: "选择收藏：标题 t" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "选择收藏：路线.pdf" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "选择收藏：装备清单" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "选择收藏：装备清单" }));
    expect(screen.getByText("已选 2 项")).toBeTruthy();
    expect(getFavorite).not.toHaveBeenCalled();

    await press("删除所选");
    expect(screen.getByText("删除选中的 2 项收藏？")).toBeTruthy();
    await press("删除");
    expect(deleteFavorites).toHaveBeenCalledWith(["t", "f"]);
    expect(await screen.findByText("已删除 2 项收藏")).toBeTruthy();
    expect(screen.queryByText("周六八点出发")).toBeNull();
    expect(screen.queryByText("路线.pdf")).toBeNull();
    expect(screen.getByText("装备清单")).toBeTruthy();
    // 删除成功后自动退出选择模式。
    expect(screen.queryByText("已选 0 项")).toBeNull();
    expect(screen.getByRole("button", { name: "选择" })).toBeTruthy();
  });

  it("选择模式：点左侧圆圈也能选中、取消选中", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("选择");
    await fireEvent.press(screen.getByTestId("favorite-check-t"));
    await fireEvent.press(screen.getByTestId("favorite-check-f"));
    expect(screen.getByText("已选 2 项")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("favorite-check-t"));
    expect(screen.getByText("已选 1 项")).toBeTruthy();
  });

  it("全选、取消全选；换分类时清空已选", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("选择");
    await press("全选");
    expect(screen.getByText("已选 6 项")).toBeTruthy();
    await press("全不选");
    expect(screen.getByText("已选 0 项")).toBeTruthy();

    await press("全选");
    await fireEvent.press(screen.getByRole("tab", { name: "图片 1" }));
    expect(screen.getByText("已选 0 项")).toBeTruthy();
  });

  it("已加载的全部删完但还有下一页：自动重新加载", async () => {
    listFavorites.mockResolvedValueOnce(page([text], "c1")).mockResolvedValue(page([link]));
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("选择");
    await press("全选");
    await press("删除所选");
    await press("删除");
    expect(await screen.findByText("https://example.com/a")).toBeTruthy();
    expect(listFavorites).toHaveBeenLastCalledWith(params());
  });

  it("删除失败：保留收藏并显示原因", async () => {
    deleteFavorites.mockRejectedValue(new Error("offline"));
    await render(<FavoritesTab />);
    await fireEvent(await screen.findByText("周六八点出发"), "longPress");
    await press("删除");
    await press("删除");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(screen.getByText("周六八点出发")).toBeTruthy();
  });
});

/** 假的服务端：收藏的标签和各标签的数量随 setFavoriteTag、createFavoriteTag、deleteFavoriteTag 变化。 */
function fakeTagServer(rows: Favorite[], names: string[] = []) {
  const createdAt = new Date(2020, 0, 1).toISOString();
  let tags = names.map(name => ({ id: `tag-${name}`, name, createdAt }));
  let stored = rows;
  const find = (id: string) => stored.find(item => item.id === id)!;
  listFavorites.mockImplementation(async query => page(stored.filter(item => !query?.tagId || item.tag?.id === query.tagId)));
  getFavorite.mockImplementation(async id => find(id));
  getFavoriteSummary.mockImplementation(async () => ({
    ...summary,
    tags: tags.map(({ id, name }) => ({ id, name, count: stored.filter(item => item.tag?.id === id).length })),
  }));
  createFavoriteTag.mockImplementation(async name => {
    const tag = { id: `tag-${name}`, name, createdAt };
    tags = [...tags, tag];
    return tag;
  });
  setFavoriteTag.mockImplementation(async (ids, tagId) => {
    const tag = tags.find(item => item.id === tagId) ?? null;
    stored = stored.map(item => (ids.includes(item.id) ? { ...item, tag } : item));
    return ids.length;
  });
  deleteFavoriteTag.mockImplementation(async tagId => {
    tags = tags.filter(tag => tag.id !== tagId);
    stored = stored.map(item => (item.tag?.id === tagId ? { ...item, tag: null } : item));
  });
  return {
    tagged: (item: Favorite, name: string): Favorite => ({ ...item, tag: { id: `tag-${name}`, name, createdAt } }),
    seed: (next: Favorite[]) => (stored = next),
  };
}
const tab = (name: string) => screen.getByRole("tab", { name });
/** 标签筛选条上的一个标签。 */
const chip = (name: string, count: number) => screen.getByRole("button", { name: `标签 ${name} ${count}` });
const type = (label: string, value: string) => fireEvent.changeText(screen.getByLabelText(label), value);
const longPress = async (content: string) => fireEvent(await screen.findByText(content), "longPress");
const radio = (name: string) => screen.getByRole("radio", { name });

describe("设置标签", () => {
  it("输入新名字：先创建标签再设置到收藏；列表显示标签，筛选栏显示数量", async () => {
    fakeTagServer([text, link]);
    await render(<FavoritesTab />);
    await longPress("周六八点出发");
    await press("设置标签");
    expect(radio("不设标签").props.accessibilityState).toEqual({ checked: true });
    await type("新建标签", " 出行 ");
    await press("添加");
    expect(radio("出行").props.accessibilityState).toEqual({ checked: true });
    await press("完成");

    expect(createFavoriteTag).toHaveBeenCalledWith("出行");
    expect(setFavoriteTag).toHaveBeenCalledWith(["t"], "tag-出行");
    expect(await screen.findByText("标签已更新")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "标签 出行 1" })).toBeTruthy();
    // 筛选栏一处，卡片上一处。
    expect(screen.getAllByText("出行")).toHaveLength(2);
    expect(screen.queryByText("设置标签")).toBeNull();
  });

  it("重名的标签不能再添加，选已有的直接使用，不重复创建", async () => {
    fakeTagServer([text], ["Trip"]);
    await render(<FavoritesTab />);
    await longPress("周六八点出发");
    await press("设置标签");
    await type("新建标签", "trip");
    await press("添加");
    expect(screen.getByText("已有同名标签")).toBeTruthy();
    await fireEvent.press(radio("Trip"));
    await press("完成");
    expect(setFavoriteTag).toHaveBeenCalledWith(["t"], "tag-Trip");
    expect(createFavoriteTag).not.toHaveBeenCalled();
  });

  it("详情：添加标签，更换时带出当前标签，“清除标签”后变为无标签", async () => {
    fakeTagServer([text], ["出行", "工作"]);
    await render(<FavoritesTab />);
    await open("标题 t");
    await press("添加标签");
    await fireEvent.press(radio("工作"));
    await press("完成");
    expect(setFavoriteTag).toHaveBeenLastCalledWith(["t"], "tag-工作");
    expect(await screen.findByRole("button", { name: "清除标签" })).toBeTruthy();

    await press("标签");
    expect(radio("工作").props.accessibilityState).toEqual({ checked: true });
    await press("取消");

    await press("清除标签");
    expect(setFavoriteTag).toHaveBeenLastCalledWith(["t"], null);
    expect(await screen.findByRole("button", { name: "添加标签" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "标签 工作 0" })).toBeTruthy();
  });

  it("名称不合法时显示服务端原因，面板保持打开", async () => {
    createFavoriteTag.mockRejectedValue(new ApiError(422, ErrorCode.VALIDATION_FAILED, "参数错误", { fields: [{ msg: "标签名最多 20 个字符" }] }, ""));
    await render(<FavoritesTab />);
    await longPress("周六八点出发");
    await press("设置标签");
    await type("新建标签", "很长".repeat(11));
    await press("添加");
    await press("完成");
    expect(await screen.findByText("标签名最多 20 个字符")).toBeTruthy();
    expect(screen.getByLabelText("新建标签")).toBeTruthy();
    expect(setFavoriteTag).not.toHaveBeenCalled();
  });

  it("标签已创建但设置失败：再点“完成”直接使用它", async () => {
    fakeTagServer([text]);
    setFavoriteTag.mockRejectedValueOnce(new Error("offline"));
    await render(<FavoritesTab />);
    await longPress("周六八点出发");
    await press("设置标签");
    await type("新建标签", "出行");
    await press("添加");
    await press("完成");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    await press("完成");
    expect(await screen.findByText("标签已更新")).toBeTruthy();
    expect(createFavoriteTag).toHaveBeenCalledTimes(1);
  });

  it("清除标签失败时显示原因", async () => {
    const server = fakeTagServer([], ["出行"]);
    server.seed([server.tagged(text, "出行")]);
    setFavoriteTag.mockRejectedValue(new Error("offline"));
    await render(<FavoritesTab />);
    await open("标题 t");
    await press("清除标签");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(screen.getByRole("button", { name: "清除标签" })).toBeTruthy();
  });

  it("多选 3 条批量设置标签，完成后退出多选", async () => {
    fakeTagServer([text, link, doc, note], ["出行"]);
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("选择");
    expect(screen.getByRole("button", { name: "设置标签" }).props.accessibilityState).toMatchObject({ disabled: true });
    for (const title of ["标题 t", "路线.pdf", "装备清单"]) await fireEvent.press(screen.getByRole("checkbox", { name: `选择收藏：${title}` }));
    await press("设置标签");
    expect(screen.getByText("将覆盖选中 3 项收藏的标签")).toBeTruthy();
    expect(radio("不设标签").props.accessibilityState).toEqual({ checked: true });
    await fireEvent.press(radio("出行"));
    await press("完成");

    expect(setFavoriteTag).toHaveBeenCalledWith(["t", "f", "n"], "tag-出行");
    expect(await screen.findByText("标签已更新")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "标签 出行 3" })).toBeTruthy();
    expect(screen.queryByText("已选 3 项")).toBeNull();
  });

  it("长按菜单的“多选”：从这一条开始选", async () => {
    await render(<FavoritesTab />);
    await longPress("周六八点出发");
    await press("多选");
    expect(screen.getByText("已选 1 项")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "选择收藏：标题 t" }).props.accessibilityState).toEqual({ checked: true });
  });
});

/** 两条“出行”、一条“工作”、一条无标签。 */
async function renderTagged() {
  const server = fakeTagServer([], ["出行", "工作"]);
  server.seed([server.tagged(text, "出行"), server.tagged(link, "出行"), server.tagged(doc, "工作"), note]);
  await render(<FavoritesTab />);
  await screen.findByRole("button", { name: "标签 出行 2" });
}

describe("按标签筛选", () => {
  it("点标签按 tagId 请求，只显示带这个标签的收藏；再点一次取消，分类不受影响", async () => {
    await renderTagged();
    expect(chip("工作", 1)).toBeTruthy();
    await fireEvent.press(chip("出行", 2));
    expect(listFavorites).toHaveBeenLastCalledWith(params({ tagId: "tag-出行" }));
    await waitFor(() => expect(screen.queryByText("装备清单")).toBeNull());
    expect(screen.getByText("周六八点出发")).toBeTruthy();
    expect(screen.queryByText("路线.pdf")).toBeNull();
    expect(chip("出行", 2).props.accessibilityState).toEqual({ selected: true });
    expect(tab("全部 6").props.accessibilityState).toEqual({ selected: true });

    await fireEvent.press(chip("出行", 2));
    expect(listFavorites).toHaveBeenLastCalledWith(params());
    expect(await screen.findByText("装备清单")).toBeTruthy();
  });

  it("分类和标签一起筛选", async () => {
    await renderTagged();
    await fireEvent.press(chip("出行", 2));
    await fireEvent.press(tab("文字 2"));
    expect(listFavorites).toHaveBeenLastCalledWith(params({ type: "text", tagId: "tag-出行" }));
  });

  it("筛选中清除标签：这条收藏从结果中消失，详情仍然开着", async () => {
    await renderTagged();
    await fireEvent.press(chip("出行", 2));
    await open("标题 t");
    await press("清除标签");
    expect(await screen.findByRole("button", { name: "添加标签" })).toBeTruthy();
    await press("返回");
    expect(screen.queryByRole("button", { name: "查看收藏：标题 t" })).toBeNull();
    expect(screen.getByRole("button", { name: "查看收藏：example.com/a" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "标签 出行 1" })).toBeTruthy();
  });
});

describe("管理标签", () => {
  it("新建标签：不用先设给收藏", async () => {
    fakeTagServer([], ["出行"]);
    await render(<FavoritesTab />);
    await press("管理标签");
    await type("新建标签", "学习");
    await press("添加");
    expect(createFavoriteTag).toHaveBeenCalledWith("学习");
    expect(await screen.findByText("已新建标签“学习”")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "标签 学习 0" })).toBeTruthy();
    expect(screen.getByLabelText("新建标签").props.value).toBe("");
  });

  it("重名的标签不能新建", async () => {
    fakeTagServer([], ["出行"]);
    await render(<FavoritesTab />);
    await press("管理标签");
    await type("新建标签", "出行");
    await press("添加");
    expect(screen.getByText("已有同名标签")).toBeTruthy();
    expect(createFavoriteTag).not.toHaveBeenCalled();
  });

  it("删除标签：二次确认后调用接口，原来带它的收藏变为无标签，回到“全部”", async () => {
    await renderTagged();
    await fireEvent.press(chip("出行", 2));
    await screen.findByText("周六八点出发");
    await press("管理标签");
    expect(screen.getByText("2 条")).toBeTruthy();
    await press("删除标签 出行");
    expect(screen.getByText("删除标签“出行”？用到它的收藏变为无标签。")).toBeTruthy();
    await press("取消");
    expect(deleteFavoriteTag).not.toHaveBeenCalled();

    await press("删除标签 出行");
    await press("删除");
    expect(deleteFavoriteTag).toHaveBeenCalledWith("tag-出行");
    expect(await screen.findByText("标签已删除")).toBeTruthy();
    expect(listFavorites).toHaveBeenLastCalledWith(params());
    expect(await screen.findByText("装备清单")).toBeTruthy();
    expect(screen.getByText("周六八点出发")).toBeTruthy();
    expect(screen.queryByText("出行")).toBeNull();
    expect(screen.queryByRole("button", { name: /标签 出行/ })).toBeNull();
    expect(chip("工作", 1)).toBeTruthy();
  });

  it("删除标签失败时保留标签并显示原因", async () => {
    await renderTagged();
    deleteFavoriteTag.mockRejectedValue(new Error("offline"));
    await press("管理标签");
    await press("删除标签 工作");
    await press("删除");
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(chip("工作", 1)).toBeTruthy();
  });

  it("没有标签时提示", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    expect(screen.getAllByText("还没有标签")).toHaveLength(1);
    await press("管理标签");
    expect(screen.getAllByText("还没有标签")).toHaveLength(2);
  });
});

describe("排序", () => {
  it("默认最近收藏；选“最近使用”后按 used 排序重新加载", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("排序：最近收藏");
    await press("最近使用");
    expect(listFavorites).toHaveBeenLastCalledWith(params({ sort: "used" }));
    expect(await screen.findByRole("button", { name: "排序：最近使用" })).toBeTruthy();
  });
});

describe("笔记", () => {
  it("正文为空或只有空白时不能保存", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("新建笔记");
    await type("笔记标题", "只有标题");
    await press("保存");
    expect(screen.getByText("请输入笔记正文")).toBeTruthy();
    await type("笔记正文", "  \n ");
    await press("保存");
    expect(screen.getByText("请输入笔记正文")).toBeTruthy();
    expect(createNote).not.toHaveBeenCalled();
    expect(screen.getByLabelText("笔记正文").props.maxLength).toBe(2000);
    expect(screen.getByLabelText("笔记标题").props.maxLength).toBe(40);
  });

  it("新建笔记：不填标题传 null，正文原样提交，然后重新加载列表", async () => {
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("新建笔记");
    await type("笔记正文", "第一行\n第二行");
    expect(screen.getByText("7 / 2000")).toBeTruthy();
    await press("保存");
    expect(createNote).toHaveBeenCalledWith({ title: null, content: "第一行\n第二行", tagId: null });
    expect(await screen.findByText("笔记已创建")).toBeTruthy();
    expect(screen.queryByLabelText("笔记正文")).toBeNull();
    expect(listFavorites).toHaveBeenCalledTimes(2);
    expect(getFavoriteSummary).toHaveBeenCalledTimes(2);
  });

  it("没有收藏时，空状态里也能新建笔记", async () => {
    listFavorites.mockResolvedValue(page([]));
    await render(<FavoritesTab />);
    await screen.findByText("还没有收藏");
    // 第一个是顶栏的图标按钮，第二个是空状态里的按钮。
    await fireEvent.press(screen.getAllByRole("button", { name: "新建笔记" })[1]);
    expect(screen.getByLabelText("笔记正文")).toBeTruthy();
  });

  it("按标签筛选时新建，默认带上这个标签", async () => {
    fakeTagServer([], ["出行"]);
    await render(<FavoritesTab />);
    await fireEvent.press(await screen.findByRole("button", { name: "标签 出行 0" }));
    expect(await screen.findByText("这个分类下还没有收藏")).toBeTruthy();
    await press("新建笔记");
    await type("笔记标题", " 清单 ");
    await type("笔记正文", "帽子");
    await press("保存");
    expect(createNote).toHaveBeenCalledWith({ title: "清单", content: "帽子", tagId: "tag-出行" });
  });

  it("在编辑器里选标签", async () => {
    fakeTagServer([text], ["出行"]);
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("新建笔记");
    await press("笔记标签");
    await fireEvent.press(radio("出行"));
    await press("完成");
    await type("笔记正文", "帽子");
    await press("保存");
    expect(createNote).toHaveBeenCalledWith({ title: null, content: "帽子", tagId: "tag-出行" });
  });

  it("编辑笔记：带出原内容，保存后详情和列表显示新内容", async () => {
    updateNote.mockResolvedValue({ ...note, title: "新清单", content: "水、帽子、帐篷" });
    await render(<FavoritesTab />);
    await open("装备清单");
    await press("编辑");
    expect(screen.getByLabelText("笔记标题").props.value).toBe("装备清单");
    expect(screen.getByLabelText("笔记正文").props.value).toBe("水、帽子");
    await type("笔记标题", "新清单");
    await type("笔记正文", "水、帽子、帐篷");
    await press("保存");

    expect(updateNote).toHaveBeenCalledWith("n", { title: "新清单", content: "水、帽子、帐篷" });
    expect(setFavoriteTag).not.toHaveBeenCalled();
    expect(await screen.findByText("笔记已保存")).toBeTruthy();
    // 详情和下面的列表各一处。
    expect(screen.getAllByText("水、帽子、帐篷")).toHaveLength(2);
    await press("返回");
    expect(screen.getByRole("button", { name: "查看收藏：新清单" })).toBeTruthy();
  });

  it("编辑时改了标签：保存内容后再设置标签", async () => {
    fakeTagServer([note], ["出行"]);
    updateNote.mockResolvedValue(note);
    await render(<FavoritesTab />);
    await longPress("装备清单");
    await press("编辑");
    await press("笔记标签");
    await fireEvent.press(radio("出行"));
    await press("完成");
    await press("保存");
    expect(updateNote).toHaveBeenCalledWith("n", { title: "装备清单", content: "水、帽子" });
    expect(setFavoriteTag).toHaveBeenCalledWith(["n"], "tag-出行");
    expect(await screen.findByRole("button", { name: "标签 出行 1" })).toBeTruthy();
  });

  it("保存失败：显示原因，保留已输入的内容", async () => {
    createNote.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "收藏数量已达上限", null, ""));
    await render(<FavoritesTab />);
    await screen.findByText("周六八点出发");
    await press("新建笔记");
    await type("笔记正文", "帽子");
    await press("保存");
    expect(await screen.findByText("收藏数量已达上限")).toBeTruthy();
    expect(screen.getByLabelText("笔记正文").props.value).toBe("帽子");
  });

  it("只有笔记可以编辑", async () => {
    await render(<FavoritesTab />);
    await open("标题 t");
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });
});

it("收藏详情和笔记编辑是全屏弹层：打开后把状态栏设为深色文字和图标", async () => {
  const setStyle = jest.spyOn(StatusBar, "setStyle");
  await render(<FavoritesTab />);

  /** onShow 只挂在 Modal 上，取最上面的那个触发。 */
  const show = () => fireEvent(screen.container.queryAll(node => node.type === "Modal").at(-1)!, "show");

  await open("装备清单");
  await show();
  expect(setStyle).toHaveBeenLastCalledWith("dark");

  setStyle.mockClear();
  await press("编辑");
  expect(screen.getByRole("header", { name: "编辑笔记" })).toBeTruthy();
  await show();
  expect(setStyle).toHaveBeenLastCalledWith("dark");
  setStyle.mockRestore();
});
