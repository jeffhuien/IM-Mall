// 个人资料页，对应 apps/web/src/pages/profile.vue 的“个人资料”分区：头像和昵称先在本页修改，点“保存”后一次提交。
import type { ProfileInput } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { pickAvatar, uploadAvatar } from "../src/avatar";
import { Avatar } from "../src/components/ui/Avatar";
import { ActionSheet } from "../src/components/ui/ActionSheet";
import { describeError } from "../src/errors";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/theme";

const NICKNAME_MAX = 32;

/** 邮箱脱敏：只露出用户名首尾各一个字符，如 a***e@example.com（与 Web 端 maskEmail 相同）。 */
function maskEmail(email: string | null): string {
  if (!email) return "未绑定";
  const [name = "", domain = ""] = email.split("@");
  return (name.length <= 2 ? name.charAt(0) + "***" : name.charAt(0) + "***" + name.charAt(name.length - 1)) + "@" + domain;
}

export default function ProfileScreen() {
  const router = useRouter();
  const user = useAuthStore(state => state.user);
  const [nickname, setNickname] = useState(user?.displayName ?? "");
  /** 还没保存的头像：undefined 没改，null 移除，字符串是新选的本地图片。 */
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  if (!user) return null;

  const shownAvatar = avatar === undefined ? user.avatarUrl : avatar;
  // 与服务端的规则一致：去除首尾空白后按码点计（表情符号算 1 个）。
  const name = nickname.trim();
  const length = [...name].length;
  const dirty = name !== user.displayName || avatar !== undefined;
  const canSave = dirty && length >= 1 && length <= NICKNAME_MAX && !saving;

  async function choose(source: "library" | "camera") {
    setChoosing(false);
    setNotice(null);
    const picked = await pickAvatar(source);
    setCameraDenied(picked.permissionDenied);
    if (picked.error) setNotice({ text: picked.error, error: true });
    if (picked.uri) setAvatar(picked.uri);
  }

  async function save() {
    if (!user || !canSave) return;
    setSaving(true);
    setNotice(null);
    try {
      const input: ProfileInput = {};
      if (name !== user.displayName) input.displayName = name;
      if (avatar !== undefined) input.avatarFileId = avatar === null ? null : await uploadAvatar(avatar);
      await useAuthStore.getState().updateProfile(input);
      setNickname(name);
      setAvatar(undefined);
      setNotice({ text: "个人资料已保存", error: false });
    } catch (e) {
      setNotice({ text: describeError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  async function copyUsername(username: string) {
    try {
      await Clipboard.setStringAsync(username);
      setNotice({ text: "已复制", error: false });
    } catch {
      setNotice({ text: "复制失败", error: true });
    }
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>个人资料</Text>
      </View>
      {notice && (
        <Text style={[styles.notice, !notice.error && styles.noticeOk]} accessibilityRole="alert">
          {notice.text}
        </Text>
      )}
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.avatarBlock}>
          <Avatar name={user.displayName} url={shownAvatar} size={96} />
          <View style={styles.avatarActions}>
            <Pressable onPress={() => setChoosing(true)} disabled={saving} accessibilityRole="button" accessibilityLabel={shownAvatar ? "更换头像" : "上传头像"}>
              <Text style={styles.link}>{shownAvatar ? "更换头像" : "上传头像"}</Text>
            </Pressable>
            {shownAvatar && (
              <Pressable onPress={() => setAvatar(user.avatarUrl ? null : undefined)} disabled={saving} accessibilityRole="button" accessibilityLabel="移除">
                <Text style={[styles.link, styles.danger]}>移除</Text>
              </Pressable>
            )}
          </View>
          {cameraDenied && (
            <View style={styles.avatarActions}>
              <Text style={styles.hint}>没有相机权限，请在系统设置中开启后重试</Text>
              <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button" accessibilityLabel="去系统设置">
                <Text style={styles.link}>去设置</Text>
              </Pressable>
            </View>
          )}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>昵称</Text>
          <TextInput
            style={styles.input}
            value={nickname}
            onChangeText={setNickname}
            editable={!saving}
            placeholder="1–32 个字符，可以与他人重名"
            placeholderTextColor={colors.muted}
            accessibilityLabel="昵称"
          />
          <View style={styles.inputFoot}>
            <Text style={styles.error}>{length === 0 ? "请输入昵称" : ""}</Text>
            <Text style={[styles.hint, length > NICKNAME_MAX && styles.danger]}>{`${length} / ${NICKNAME_MAX}`}</Text>
          </View>
        </View>

        <View style={styles.row}>
          <Text style={styles.label}>用户名</Text>
          <Text style={styles.value}>{user.username}</Text>
          <Pressable onPress={() => void copyUsername(user.username)} hitSlop={8} accessibilityRole="button" accessibilityLabel="复制用户名">
            <Text style={styles.link}>复制</Text>
          </Pressable>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>邮箱</Text>
          <Text style={styles.value}>{maskEmail(user.email)}</Text>
        </View>

        <Pressable
          style={[styles.save, !canSave && styles.disabled]}
          onPress={() => void save()}
          disabled={!canSave}
          accessibilityRole="button"
          accessibilityLabel="保存"
          accessibilityState={{ disabled: !canSave }}
        >
          <Text style={styles.saveText}>{saving ? "正在保存…" : "保存"}</Text>
        </Pressable>
      </ScrollView>
      {choosing && (
        <ActionSheet
          items={[
            { label: "从相册选择", onPress: () => void choose("library") },
            { label: "拍照", onPress: () => void choose("camera") },
          ]}
          onClose={() => setChoosing(false)}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  notice: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  noticeOk: { color: colors.success, backgroundColor: colors.background },
  body: { padding: 24, gap: 20 },
  avatarBlock: { alignItems: "center", gap: 12 },
  avatarActions: { flexDirection: "row", alignItems: "center", gap: 24 },
  link: { fontSize: 15, color: colors.primary },
  danger: { color: colors.danger },
  field: { gap: 6 },
  label: { width: 56, fontSize: 14, color: colors.muted },
  input: { borderRadius: 8, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: colors.text },
  inputFoot: { flexDirection: "row", justifyContent: "space-between" },
  error: { fontSize: 12, color: colors.danger },
  hint: { fontSize: 12, color: colors.muted },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  value: { flex: 1, fontSize: 16, color: colors.text },
  save: { alignItems: "center", backgroundColor: colors.primary, borderRadius: 8, paddingVertical: 12 },
  saveText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
  disabled: { opacity: 0.6 },
});
