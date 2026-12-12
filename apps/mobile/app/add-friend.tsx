// 添加好友页，对应 apps/web/src/pages/friends.vue 的“添加好友”：按昵称或用户名查找、可能认识的人、发送申请。
import { listDemoAccounts, searchUsers, type UserSearchResult } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AddFriendDialog } from "../src/components/AddFriendDialog";
import { Avatar } from "../src/components/ui/Avatar";
import { describeError, describeFriendError, isConflict } from "../src/errors";
import { type RelationView, relationOf } from "../src/friendRequests";
import { useAuthStore } from "../src/stores/auth";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/theme";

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

  function onSent(user: UserSearchResult, accepted: boolean) {
    setAdding(null);
    setActionError("");
    setOverrides(prev => ({ ...prev, [user.id]: accepted ? "friend" : "sent" }));
    setNotice(accepted ? "对方也向你发送过申请，已直接成为好友" : "好友申请已发送，等待对方验证");
  }

  async function accept(user: UserSearchResult) {
    if (!user.pendingRequestId) return;
    setNotice("");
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

  function action(user: UserSearchResult) {
    const relation = relationOf(user, friendIds, overrides);
    if (relation === "friend") return <Text style={styles.state}>已是好友</Text>;
    if (relation === "sent") return <Text style={styles.state}>已申请</Text>;
    if (relation === "incoming")
      return (
        <Pressable style={styles.button} onPress={() => void accept(user)} accessibilityRole="button" accessibilityLabel={`同意 ${user.displayName} 的申请`}>
          <Text style={styles.buttonText}>同意</Text>
        </Pressable>
      );
    return (
      <Pressable style={styles.button} onPress={() => setAdding(user)} accessibilityRole="button" accessibilityLabel={`添加 ${user.displayName}`}>
        <Text style={styles.buttonText}>添加</Text>
      </Pressable>
    );
  }

  const searching = query !== "";
  const rows = searching ? results : recommends;
  const status = searching ? searchStatus : recommendStatus;
  const failed = searching ? searchError : "推荐加载失败";

  function listEmpty() {
    if (status === "loading")
      return (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      );
    if (status === "error")
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>{searching ? "查找失败" : failed}</Text>
          {searching && <Text style={styles.emptyText}>{searchError}</Text>}
          <Pressable style={styles.retry} onPress={reload} accessibilityRole="button" accessibilityLabel="重试">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>{searching ? "没有找到相关用户" : "暂无推荐"}</Text>
        {searching && <Text style={styles.emptyText}>换个昵称或用户名试试</Text>}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>添加好友</Text>
      </View>
      <View style={styles.searchBar}>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={changeText}
          onSubmitEditing={submitSearch}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="输入昵称或用户名"
          placeholderTextColor={colors.muted}
          accessibilityLabel="搜索关键词"
        />
        <Pressable style={styles.button} onPress={submitSearch} accessibilityRole="button" accessibilityLabel="搜索">
          <Text style={styles.buttonText}>搜索</Text>
        </Pressable>
      </View>
      {inputError !== "" && <Text style={styles.error}>{inputError}</Text>}
      {actionError !== "" && <Text style={styles.error}>{actionError}</Text>}
      {notice !== "" && <Text style={styles.notice}>{notice}</Text>}
      <FlatList
        data={status === "ready" ? rows : []}
        keyExtractor={item => item.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Avatar name={item.displayName} url={item.avatarUrl} size={44} />
            <View style={styles.names}>
              <Text style={styles.name} numberOfLines={1}>
                {item.displayName}
              </Text>
              <Text style={styles.username} numberOfLines={1}>
                @{item.username}
              </Text>
            </View>
            {action(item)}
          </View>
        )}
        contentContainerStyle={rows.length && status === "ready" ? undefined : styles.emptyList}
        ListHeaderComponent={!searching && status === "ready" && rows.length ? <Text style={styles.section}>可能认识的人</Text> : undefined}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={
          searching && status === "ready" && results.length < total ? (
            <Pressable style={styles.more} onPress={() => void search(query, page + 1)} disabled={loadingMore} accessibilityRole="button" accessibilityLabel="加载更多">
              <Text style={styles.moreText}>{loadingMore ? "加载中…" : "加载更多"}</Text>
              {searchError !== "" && <Text style={styles.footerError}>{searchError}</Text>}
            </Pressable>
          ) : undefined
        }
      />
      {adding && <AddFriendDialog target={adding} onClose={() => setAdding(null)} onSent={request => onSent(adding, request.status === "accepted")} onFailed={e => isConflict(e) && reload()} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  input: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15, color: colors.text },
  button: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 8 },
  buttonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  notice: { fontSize: 13, color: colors.success, paddingHorizontal: 16, paddingVertical: 8 },
  section: { fontSize: 13, color: colors.muted, paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  names: { flex: 1 },
  name: { fontSize: 15, color: colors.text },
  username: { fontSize: 12, color: colors.muted },
  state: { fontSize: 13, color: colors.muted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  more: { alignItems: "center", paddingVertical: 14, gap: 4 },
  moreText: { fontSize: 14, color: colors.primary },
  footerError: { fontSize: 12, color: colors.danger },
});
