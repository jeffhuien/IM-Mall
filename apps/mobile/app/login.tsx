// 登录页，对应 apps/web/src/pages/login.vue：界面按手机习惯重新排版，校验、文案和验证码规则与 Web 端相同。
import { ApiError, type DemoAccounts, ErrorCode, listDemoAccounts } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, type TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CaptchaImage } from "../src/components/CaptchaImage";
import { Avatar } from "../src/components/ui/Avatar";
import { Button } from "../src/components/ui/Button";
import { Icon } from "../src/components/ui/Icon";
import { TextField } from "../src/components/ui/TextField";
import { describeLoginError } from "../src/errors";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/tokens";
import { captchaRequired, useCaptcha } from "../src/useCaptcha";

export default function LoginScreen() {
  const router = useRouter();
  const login = useAuthStore(state => state.login);
  const captcha = useCaptcha();
  const captchaInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // 账号不存在时，在错误提示里附“注册新账号”入口（与 Web 端相同）。
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(false);
  const [demo, setDemo] = useState<DemoAccounts | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    listDemoAccounts().then(setDemo, () => setDemo(null));
  }, []);

  async function submit(name = username, pass = password) {
    setError("");
    setNotFound(false);
    if (!name.trim()) return setError("请输入用户名或邮箱");
    if (!pass) return setError("请输入密码");
    const answer = captcha.answer();
    if (captchaRequired && captcha.code.trim().length !== 4) return setError(captcha.code.trim() ? "图形验证码为 4 位字符" : "请输入图形验证码");
    if (!answer && captchaRequired) return setError("图形验证码未加载，请点击图片重试");
    setLoading(true);
    try {
      // 成功后 auth store 的状态变为 authenticated，路由自动进入标签页。
      await login(name.trim(), pass, answer);
    } catch (e) {
      // 图形验证码校验一次即作废，失败后都换一张。
      captcha.refresh();
      setError(describeLoginError(e));
      setNotFound(e instanceof ApiError && e.code === ErrorCode.AUTH_ACCOUNT_NOT_FOUND);
      setLoading(false);
    }
  }

  // 演示账号就是普通账号：点击后填入用户名和初始密码。需要验证码时等用户输入，不需要时（开发构建）直接登录。
  function pickDemo(account: string) {
    const pass = demo?.password ?? "";
    setPicked(account);
    setUsername(account);
    setPassword(pass);
    setError("");
    if (captchaRequired) captchaInput.current?.focus();
    else void submit(account, pass);
  }

  return (
    <SafeAreaView className="flex-1 bg-surface">
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1">
        <ScrollView contentContainerClassName="px-6 pb-8 pt-8" keyboardShouldPersistTaps="handled">
          <View className="flex-row items-center gap-2.5">
            <View className="h-10 w-10 items-center justify-center rounded-md bg-primary600">
              <Icon name="chat" size={22} color={colors.surface} strokeWidth={2.2} />
            </View>
            <Text className="text-brand text-ink">IM Mall</Text>
          </View>
          <Text className="mt-8 text-authTitle text-ink" accessibilityRole="header">
            登录
          </Text>
          <Text className="mt-1.5 text-control text-muted">用用户名或邮箱登录，或选择下面的演示账号</Text>

          <View className="mt-6 gap-4">
            <TextField
              label="用户名或邮箱"
              value={username}
              onChangeText={text => {
                setUsername(text);
                setPicked(null);
              }}
              placeholder="例如 alice 或 name@example.com"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
            />
            <TextField label="密码" value={password} onChangeText={setPassword} placeholder="请输入密码" secureTextEntry autoCapitalize="none" autoComplete="current-password" />
            <TextField
              ref={captchaInput}
              label="图形验证码"
              value={captcha.code}
              onChangeText={text => captcha.setCode(text.toUpperCase())}
              placeholder="4 位字符"
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect={false}
              onSubmitEditing={() => void submit()}
              right={<CaptchaImage captcha={captcha} onRefresh={captcha.refresh} />}
            />

            {error ? (
              <Text className="rounded-control border border-dangerBorder bg-dangerBg px-3 py-2.5 text-secondary text-dangerText" accessibilityRole="alert">
                {error}
                {notFound ? (
                  <Text className="font-semibold text-primary700" onPress={() => router.push("/register")}>
                    ，或注册新账号
                  </Text>
                ) : null}
              </Text>
            ) : null}

            <Button label={loading ? "登录中…" : "登录"} onPress={() => void submit()} loading={loading} />
          </View>

          <Pressable className="mt-2 min-h-11 items-center justify-center" onPress={() => router.push("/register")} accessibilityRole="link">
            <Text className="text-secondary text-muted">
              还没有账号？<Text className="font-semibold text-primary700">注册</Text>
            </Text>
          </Pressable>

          {demo?.rows.length ? (
            <View className="mt-6">
              <View className="flex-row items-center gap-3">
                <View className="h-px flex-1 bg-line" />
                <Text className="text-caption font-medium text-subtle">演示账号 · 点击填入</Text>
                <View className="h-px flex-1 bg-line" />
              </View>
              <View className="mt-4 flex-row flex-wrap gap-2.5">
                {demo.rows.map(row => (
                  <Pressable
                    key={row.username}
                    className={`min-h-[60px] w-[48%] flex-row items-center gap-2.5 rounded-md border p-3 active:bg-fillSoft ${picked === row.username ? "border-primary600 bg-primary50" : "border-line"}`}
                    onPress={() => pickDemo(row.username)}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityState={{ selected: picked === row.username }}
                  >
                    <Avatar name={row.displayName} url={null} size={36} />
                    <View className="min-w-0 flex-1">
                      <Text className="text-control font-semibold text-ink" numberOfLines={1}>
                        {row.displayName}
                      </Text>
                      <Text className="text-meta text-subtle" numberOfLines={1}>
                        {row.username}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
              <Text className="mt-3 text-caption text-subtle">演示账号初始密码均为 {demo.password}，填入后输入图形验证码即可登录。</Text>
            </View>
          ) : null}

          <Text className="mt-8 text-center text-meta text-subtle">学习型演示项目。演示数据对所有访客可见，{"\n"}请勿填写真实敏感信息。</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
