// 个人资料页，对应 apps/web/src/pages/profile.vue 的“个人资料”分区。原型：ui-design/mobile/me.html 的个人资料。
// 换头像、删头像选好就保存；昵称在底部面板里改，点“保存”提交。
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { pickAvatar, uploadAvatar } from "../src/avatar";
import { ActionSheet } from "../src/components/ui/ActionSheet";
import { Avatar } from "../src/components/ui/Avatar";
import { BottomSheet } from "../src/components/ui/BottomSheet";
import { Button } from "../src/components/ui/Button";
import { Icon } from "../src/components/ui/Icon";
import { PushHeader } from "../src/components/ui/PushHeader";
import { Toast, useToast } from "../src/components/ui/Toast";
import { describeError } from "../src/errors";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/tokens";

const NICKNAME_MAX = 32;

/** 邮箱脱敏：只露出用户名首尾各一个字符，如 a***e@example.com（与 Web 端 maskEmail 相同）。 */
function maskEmail(email: string | null): string {
  if (!email) return "未绑定";
  const [name = "", domain = ""] = email.split("@");
  return (name.length <= 2 ? name.charAt(0) + "***" : name.charAt(0) + "***" + name.charAt(name.length - 1)) + "@" + domain;
}

const ROW = "min-h-[54px] flex-row items-center gap-3 px-4";

export default function ProfileScreen() {
  const user = useAuthStore(state => state.user);
  const toast = useToast();
  const [sheet, setSheet] = useState<"avatar" | "name" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState("");
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  // 与服务端的规则一致：去除首尾空白后按码点计（表情符号算 1 个）。
  const name = nameDraft.trim();
  const length = [...name].length;
  const canSave = length >= 1 && length <= NICKNAME_MAX && name !== user.displayName && !saving;

  /** 换头像、删头像：成功或失败都用轻提示告诉用户。 */
  async function changeAvatar(task: () => Promise<string | null>, done: string) {
    setUploading(true);
    try {
      await useAuthStore.getState().updateProfile({ avatarFileId: await task() });
      toast.show(done);
    } catch (e) {
      toast.show(describeError(e));
    } finally {
      setUploading(false);
    }
  }

  async function choose(source: "library" | "camera") {
    setSheet(null);
    const picked = await pickAvatar(source);
    setCameraDenied(picked.permissionDenied);
    if (picked.error) toast.show(picked.error);
    const uri = picked.uri;
    if (uri) await changeAvatar(() => uploadAvatar(uri), "头像已更新");
  }

  function openName() {
    setNameDraft(user?.displayName ?? "");
    setNameError("");
    setSheet("name");
  }

  async function saveName() {
    if (!canSave) return;
    setSaving(true);
    setNameError("");
    try {
      await useAuthStore.getState().updateProfile({ displayName: name });
      setSheet(null);
      toast.show("昵称已保存");
    } catch (e) {
      setNameError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  async function copyUsername(username: string) {
    try {
      await Clipboard.setStringAsync(username);
      toast.show("已复制用户名");
    } catch {
      toast.show("复制失败");
    }
  }

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <PushHeader title="个人资料" />
      <ScrollView contentContainerClassName="pb-6" keyboardShouldPersistTaps="handled">
        <View className="items-center bg-surface pb-6 pt-4">
          <Pressable onPress={() => setSheet("avatar")} disabled={uploading} accessibilityRole="button" accessibilityLabel="更换头像">
            <Avatar name={user.displayName} url={user.avatarUrl} size={96} />
            {uploading && (
              <View className="absolute inset-0 items-center justify-center rounded-full bg-mask">
                <ActivityIndicator color={colors.surface} accessibilityLabel="正在上传" />
              </View>
            )}
            <View className="absolute bottom-0 right-0 h-8 w-8 items-center justify-center rounded-full border-[3px] border-surface bg-ink">
              <Icon name="camera" size={16} color={colors.surface} strokeWidth={2} />
            </View>
          </Pressable>
          <Text className="mt-3 text-caption text-subtle">点击更换头像，支持 JPEG、PNG、WebP</Text>
          {cameraDenied && (
            <View className="mt-2 flex-row items-center gap-3 px-4">
              <Text className="flex-1 text-caption text-danger">没有相机权限，请在系统设置中开启后重试</Text>
              <Pressable className="h-11 justify-center" onPress={() => void Linking.openSettings()} accessibilityRole="button" accessibilityLabel="去系统设置">
                <Text className="text-secondary font-semibold text-primary700">去设置</Text>
              </Pressable>
            </View>
          )}
        </View>

        <View className="mt-2.5 bg-surface">
          <Pressable className={`${ROW} active:bg-fill`} onPress={openName} accessibilityRole="button" accessibilityLabel="修改昵称">
            <Text className="w-[72px] text-body text-ink">昵称</Text>
            <Text className="flex-1 text-right text-control text-muted" numberOfLines={1}>
              {user.displayName}
            </Text>
            <Icon name="chevron" color={colors.placeholder} />
          </Pressable>
          <View className="ml-4 h-px bg-divider" />
          <Pressable className={`${ROW} active:bg-fill`} onPress={() => void copyUsername(user.username)} accessibilityRole="button" accessibilityLabel="复制用户名">
            <Text className="w-[72px] text-body text-ink">用户名</Text>
            <Text className="flex-1 text-right text-control text-muted" numberOfLines={1}>
              {user.username}
            </Text>
            <Icon name="copy" size={18} color={colors.placeholder} />
          </Pressable>
          <View className="ml-4 h-px bg-divider" />
          <View className={ROW}>
            <Text className="w-[72px] text-body text-ink">邮箱</Text>
            <Text className="flex-1 text-right text-control text-muted" numberOfLines={1}>
              {maskEmail(user.email)}
            </Text>
          </View>
        </View>
        <Text className="px-4 pt-3 text-meta text-subtle">用户名和邮箱注册后不能在这里修改。昵称会同步到商城。</Text>
      </ScrollView>

      {sheet === "avatar" && (
        <ActionSheet
          items={[
            { label: "拍照", onPress: () => void choose("camera") },
            { label: "从相册选择", onPress: () => void choose("library") },
            ...(user.avatarUrl
              ? [
                  {
                    label: "删除头像",
                    danger: true,
                    onPress: () => {
                      setSheet(null);
                      void changeAvatar(async () => null, "已删除头像");
                    },
                  },
                ]
              : []),
          ]}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "name" && (
        <BottomSheet onClose={() => setSheet(null)}>
          <View className="h-14 flex-row items-center justify-between">
            <Pressable className="-ml-2 h-11 justify-center px-2" onPress={() => setSheet(null)} disabled={saving} accessibilityRole="button" accessibilityLabel="取消">
              <Text className="text-control text-muted">取消</Text>
            </Pressable>
            <Text className="text-navTitle text-ink" accessibilityRole="header">
              修改昵称
            </Text>
            <Button compact label="保存" loading={saving} disabled={!canSave} onPress={() => void saveName()} />
          </View>
          <TextInput
            className="h-12 rounded-control border border-field px-3 text-control text-ink focus:border-primary600"
            value={nameDraft}
            onChangeText={setNameDraft}
            editable={!saving}
            placeholder="好友和群成员看到的名字"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="昵称"
            autoFocus
          />
          <View className="mt-1 flex-row justify-between">
            <Text className="text-meta text-danger" accessibilityRole={nameError || length === 0 ? "alert" : undefined}>
              {nameError || (length === 0 ? "请输入昵称" : "")}
            </Text>
            <Text className={`text-meta ${length > NICKNAME_MAX ? "text-danger" : "text-subtle"}`}>{`${length} / ${NICKNAME_MAX}`}</Text>
          </View>
        </BottomSheet>
      )}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
