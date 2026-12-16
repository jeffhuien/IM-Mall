// 添加好友页，对应 apps/web/src/pages/friends.vue 的“添加好友”：按昵称或用户名查找、可能认识的人、发送申请。原型：ui-design/mobile/add-friend.html。
import { listDemoAccounts, searchUsers, type UserSearchResult } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AddFriendDialog } from "../src/components/AddFriendDialog";
import { Avatar } from "../src/components/ui/Avatar";
import { Button } from "../src/components/ui/Button";
import { Icon } from "../src/components/ui/Icon";
import { PushHeader } from "../src/components/ui/PushHeader";
import { Toast, useToast } from "../src/components/ui/Toast";
import { describeError, describeFriendError, isConflict } from "../src/errors";
import { type RelationView, relationOf } from "../src/friendRequests";
import { useAuthStore } from "../src/stores/auth";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/tokens";

const PAGE_SIZE = 20;

type Status = "loading" | "ready" | "error";

export default function AddFriendScreen() {
  const router = useRouter();
  const myUsername = useAuthStore(state => state.user?.username);
  const friends = useFriendsStore(state => state.friends);
  const friendIds = useMemo(() => new Set(friends.map(friend => friend.id)), [friends]);

  const [text, setText] = useState("");
  /** 已搜索的关键词；空表示没有在搜索，显示“可能认识的人”。 */
  const [query, setQuery] = useState("");
  const [inputError, setInputError] = useState("");
  const [recommends, setRecommends] = useState<UserSearchResult[]>([]);
  const [recommendStatus, setRecommendStatus] = useState<Status>("loading");
  const [results, setResults] = useState<UserSearchResult[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchStatus, setSearchStatus] = useState<Status>("ready");
  const [searchError, setSearchError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  /** 在本页发送申请、同意申请之后的关系（服务端返回的关系是加载时的）。 */
  const [overrides, setOverrides] = useState<Record<string, RelationView>>({});
  const [adding, setAdding] = useState<UserSearchResult | null>(null);
  const [notice, setNotice] = useState("");
  /** 刚发出申请、还在等对方验证的用户：对方通过成为好友后，“等待对方验证”的提示不再显示。 */
  const [waitingFor, setWaitingFor] = useState("");
  const toast = useToast();
  const [actionError, setActionError] = useState("");
  /** 最近一次加载的序号：关键词变了、重新加载了，旧请求返回后丢弃。 */
  const recommendId = useRef(0);
  const searchId = useRef(0);

  // 服务端显示已是好友、本地列表里却没有（如对方刚同意了申请）：重新拉取好友列表。
  function remember(rows: UserSearchResult[]) {
    if (rows.some(user => user.relation === "friend" && !friendIds.has(user.id)))
      useFriendsStore
        .getState()
        .refresh()
        .catch(() => {});
  }

  // 可能认识的人：演示账号中除自己以外的人。
  async function loadRecommends() {
    const id = ++recommendId.current;
    setRecommendStatus("loading");
    try {
      const demo = await listDemoAccounts();
      const found = await Promise.all(
        demo.rows
          .filter(account => account.username !== myUsername)
          .map(account => searchUsers({ keyword: account.username, page: 1, pageSize: PAGE_SIZE }).then(res => res.rows.find(user => user.username === account.username))),
      );
      if (id !== recommendId.current) return;
      const rows = found.filter((user): user is UserSearchResult => !!user);
      remember(rows);
      setRecommends(rows);
      setOverrides({});
      setRecommendStatus("ready");
    } catch {
      if (id === recommendId.current) setRecommendStatus("error");
    }
  }

  async function search(keyword: string, nextPage: number) {
    const id = ++searchId.current;
    if (nextPage === 1) setSearchStatus("loading");
    else setLoadingMore(true);
    setSearchError("");
    try {
      const res = await searchUsers({ keyword, page: nextPage, pageSize: PAGE_SIZE });
      if (id !== searchId.current) return;
      remember(res.rows);
      setResults(prev => (nextPage === 1 ? res.rows : [...prev, ...res.rows.filter(user => !prev.some(old => old.id === user.id))]));
      setTotal(res.total);
      setPage(nextPage);
      if (nextPage === 1) setOverrides({});
      setSearchStatus("ready");
    } catch (e) {
      if (id !== searchId.current) return;
      setSearchError(describeError(e));
      if (nextPage === 1) setSearchStatus("error");
    } finally {
      if (id === searchId.current) setLoadingMore(false);
    }
  }

  useEffect(() => {
    void loadRecommends();
    // 只在进入页面时加载一次。
  }, []);

  function submitSearch() {
    const keyword = text.trim();
    // 只校验一项：关键词不能为空。
    if (!keyword) {
      setInputError("请输入要查找的昵称或用户名");
      return;
    }
    setInputError("");
    setNotice("");
    setWaitingFor("");
    setActionError("");
    setQuery(keyword);
    void search(keyword, 1);
  }

  function changeText(value: string) {
    setText(value);
    if (value === "") {
      // 清空关键词：回到“可能认识的人”。
      searchId.current++;
      setLoadingMore(false);
      setSearchStatus("ready");
      setQuery("");
      setInputError("");
      setSearchError("");
    }
  }

  /** 与服务端状态不一致（409000）时重新加载当前列表。 */
  function reload() {
    if (query) void search(query, 1);
    else void loadRecommends();
  }

  async function copyMine() {
    if (!myUsername) return;
    await Clipboard.setStringAsync(myUsername);
    toast.show("已复制用户名");
  }

  function onSent(user: UserSearchResult, accepted: boolean) {
    setAdding(null);
    setActionError("");
    setOverrides(prev => ({ ...prev, [user.id]: accepted ? "friend" : "sent" }));
    setNotice(accepted ? "对方也向你发送过申请，已直接成为好友" : "好友申请已发送，等待对方验证");
    setWaitingFor(accepted ? "" : user.id);
  }

  async function accept(user: UserSearchResult) {
    if (!user.pendingRequestId) return;
    setNotice("");
    setWaitingFor("");
    setActionError("");
    try {
      await useFriendsStore.getState().handle(user.pendingRequestId, "accepted");
      setOverrides(prev => ({ ...prev, [user.id]: "friend" }));
      setNotice(`已添加 ${user.displayName} 为好友，可以开始聊天了`);
    } catch (e) {
      setActionError(describeFriendError(e));
      if (isConflict(e)) reload();
    }
  }

  const searching = query !== "";
  const rows = searching ? results : recommends;
  const status = searching ? searchStatus : recommendStatus;

  function action(user: UserSearchResult) {
    const relation = relationOf(user, friendIds, overrides);
    if (relation === "friend") return <Text className="text-caption text-subtle">已是好友</Text>;
    if (relation === "sent") return <Text className="text-caption text-subtle">已申请</Text>;
    if (relation === "incoming") return <Button label="同意" compact accessibilityLabel={`同意 ${user.displayName} 的申请`} onPress={() => void accept(user)} />;
    return <Button label="添加" compact accessibilityLabel={`添加 ${user.displayName}`} onPress={() => setAdding(user)} />;
  }

  function listEmpty() {
    if (status === "loading")
      return (
        <View className="bg-surface" accessibilityLabel="加载中" accessibilityState={{ busy: true }}>
          {Array.from({ length: 5 }, (_, index) => (
            <View key={index} className="flex-row items-center gap-3 px-4 py-3">
              <View className="h-11 w-11 animate-pulse rounded-full bg-fill" />
              <View className="flex-1 gap-2">
                <View className="h-3.5 w-1/3 animate-pulse rounded bg-fill" />
                <View className="h-3 w-1/2 animate-pulse rounded bg-fill" />
              </View>
            </View>
          ))}
        </View>
      );
    if (status === "error")
      return (
        <View className="items-center gap-2 px-6 py-14">
          <Text className="text-body font-semibold text-ink">{searching ? "查找失败" : "推荐加载失败"}</Text>
          {searching && <Text className="text-center text-caption text-subtle">{searchError}</Text>}
          <Button label="重试" className="mt-2 px-8" onPress={reload} />
        </View>
      );
    return (
      <View className="items-center px-8 py-16">
        <View className="h-16 w-16 items-center justify-center rounded-full bg-fill">
          <Icon name="search" size={32} color={colors.placeholder} />
        </View>
        <Text className="mt-4 text-control font-semibold text-ink">{searching ? "没有找到相关用户" : "暂无推荐"}</Text>
        {searching && <Text className="mt-1 text-center text-caption text-subtle">换个昵称或用户名试试</Text>}
      </View>
    );
  }

  const header = (
    <>
      {inputError !== "" && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{inputError}</Text>}
      {actionError !== "" && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{actionError}</Text>}
      {notice !== "" && !friendIds.has(waitingFor) && <Text className="px-4 py-2 text-caption text-success">{notice}</Text>}
      {!searching && (
        <View className="mx-4 mt-3 flex-row items-center gap-3 rounded-card bg-surface p-4">
          <Avatar name={myUsername ?? ""} url={null} size={44} />
          <View className="min-w-0 flex-1">
            <Text className="text-caption text-subtle">我的用户名</Text>
            <Text className="text-body font-semibold text-ink" numberOfLines={1}>
              {myUsername}
            </Text>
          </View>
          <Pressable className="h-9 justify-center rounded-full bg-fill px-3.5 active:bg-pressed" onPress={() => void copyMine()} accessibilityRole="button" accessibilityLabel="复制用户名">
            <Text className="text-caption font-semibold text-muted">复制</Text>
          </Pressable>
        </View>
      )}
      {!searching && <Text className="px-6 pt-2 text-meta text-subtle">把用户名告诉朋友，对方搜索后可以向你发送好友申请。</Text>}
      {!searching && status === "ready" && rows.length > 0 && <Text className="px-4 pb-2 pt-6 text-caption text-subtle">可能认识的人</Text>}
      {searching && status === "ready" && rows.length > 0 && <Text className="px-4 pb-2 pt-3 text-caption text-subtle">找到 {total} 位用户</Text>}
    </>
  );

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <View className="flex-1">
        <PushHeader
          title="添加好友"
          right={
            <Pressable className="h-11 justify-center px-3" onPress={() => router.push("/new-friends")} accessibilityRole="button" accessibilityLabel="新的朋友">
              <Text className="text-control text-primary700">新的朋友</Text>
            </Pressable>
          }
        />
        <View className="flex-row items-center gap-2 bg-surface px-4 pb-3">
          <View className="h-10 min-w-0 flex-1 flex-row items-center gap-2 rounded-md bg-fill px-3">
            <Icon name="search" size={18} color={colors.subtle} strokeWidth={2} />
            <TextInput
              className="min-w-0 flex-1 text-body text-ink"
              value={text}
              onChangeText={changeText}
              onSubmitEditing={submitSearch}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="用户名或昵称"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="搜索关键词"
            />
            {text !== "" && (
              <Pressable className="-mr-3 h-10 w-10 items-center justify-center" onPress={() => changeText("")} accessibilityRole="button" accessibilityLabel="清空">
                <Icon name="close" size={16} color={colors.subtle} strokeWidth={2} />
              </Pressable>
            )}
          </View>
          <Pressable className="h-10 justify-center rounded-control px-2 active:bg-primary50" onPress={submitSearch} accessibilityRole="button" accessibilityLabel="搜索">
            <Text className="text-control font-semibold text-primary700">搜索</Text>
          </Pressable>
        </View>
        <FlatList
          className="flex-1"
          data={status === "ready" ? rows : []}
          keyExtractor={item => item.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <View className="flex-row items-center gap-3 border-b border-divider bg-surface px-4 py-2.5">
              <Avatar name={item.displayName} url={item.avatarUrl} size={44} bot={item.isBot} />
              <View className="min-w-0 flex-1">
                <Text className="text-body text-ink" numberOfLines={1}>
                  {item.displayName}
                </Text>
                <Text className="text-caption text-subtle" numberOfLines={1}>
                  @{item.username}
                </Text>
              </View>
              {action(item)}
            </View>
          )}
          ListHeaderComponent={header}
          ListEmptyComponent={listEmpty()}
          ListFooterComponent={
            searching && status === "ready" && results.length < total ? (
              <Pressable className="items-center gap-1 py-4" onPress={() => void search(query, page + 1)} disabled={loadingMore} accessibilityRole="button" accessibilityLabel="加载更多">
                <Text className="text-secondary font-semibold text-primary700">{loadingMore ? "加载中…" : "加载更多"}</Text>
                {searchError !== "" && <Text className="text-meta text-danger">{searchError}</Text>}
              </Pressable>
            ) : undefined
          }
        />
      </View>
      {adding && <AddFriendDialog target={adding} onClose={() => setAdding(null)} onSent={request => onSent(adding, request.status === "accepted")} onFailed={e => isConflict(e) && reload()} />}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
