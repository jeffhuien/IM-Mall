// 登录页，对应 apps/web/src/pages/login.vue：界面按手机习惯重新排版，校验、文案和验证码规则与 Web 端相同。
import { ApiError, type DemoAccounts, ErrorCode, listDemoAccounts } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../src/components/Avatar";
import { describeLoginError } from "../src/errors";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/theme";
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
    <SafeAreaView style={styles.page}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.page}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.brand}>IM Mall</Text>
          <Text style={styles.title}>登录</Text>
          <Text style={styles.hint}>使用用户名或邮箱登录，或从下方选择演示账号</Text>

          {error ? (
            <Text style={styles.alert} accessibilityRole="alert">
              {error}
              {notFound ? (
                <Text style={styles.link} onPress={() => router.push("/register")}>
                  ，或注册新账号
                </Text>
              ) : null}
            </Text>
          ) : null}

          <Text style={styles.label}>用户名或邮箱</Text>
          <TextInput
            style={styles.input}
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

          <Text style={styles.label}>密码</Text>
          <TextInput style={styles.input} value={password} onChangeText={setPassword} placeholder="请输入密码" secureTextEntry autoCapitalize="none" autoComplete="current-password" />

          <Text style={styles.label}>图形验证码</Text>
          <View style={styles.captchaRow}>
            <TextInput
              ref={captchaInput}
              style={[styles.input, styles.captchaInput]}
              value={captcha.code}
              onChangeText={text => captcha.setCode(text.toUpperCase())}
              placeholder="4 位字符"
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect={false}
              onSubmitEditing={() => void submit()}
            />
            <Pressable
              style={styles.captchaImage}
              onPress={captcha.refresh}
              accessibilityRole="button"
              accessibilityLabel={captcha.state === "failed" ? "图形验证码加载失败，点击重试" : "看不清，换一张"}
            >
              {captcha.state === "ready" && captcha.captcha ? (
                <Image source={{ uri: captcha.captcha.image }} style={styles.captchaPicture} resizeMode="cover" />
              ) : captcha.state === "loading" ? (
                <ActivityIndicator />
              ) : (
                <Text style={styles.captchaFailed}>{captcha.failure || "加载失败"}，点击重试</Text>
              )}
            </Pressable>
          </View>

          <Pressable style={[styles.submit, loading && styles.disabled]} onPress={() => void submit()} disabled={loading} accessibilityRole="button">
            <Text style={styles.submitText}>{loading ? "登录中…" : "登录"}</Text>
          </Pressable>

          <Pressable style={styles.switchRow} onPress={() => router.push("/register")} accessibilityRole="link">
            <Text style={styles.hint}>
              还没有账号？<Text style={styles.link}>注册</Text>
            </Text>
          </Pressable>

          {demo?.rows.length ? (
            <View style={styles.demo}>
              <Text style={styles.demoTitle}>演示账号 · 点击填入</Text>
              <View style={styles.demoGrid}>
                {demo.rows.map(row => (
                  <Pressable
                    key={row.username}
                    style={[styles.demoItem, picked === row.username && styles.demoPicked]}
                    onPress={() => pickDemo(row.username)}
                    disabled={loading}
                    accessibilityRole="button"
                  >
                    <Avatar name={row.displayName} url={null} size={36} />
                    <View style={styles.demoText}>
                      <Text style={styles.demoName}>{row.displayName}</Text>
                      <Text style={styles.demoUser}>{row.username}</Text>
                    </View>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.hint}>演示账号初始密码均为 {demo.password}，填入后输入图形验证码即可登录。</Text>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: 24, gap: 8 },
  brand: { fontSize: 20, fontWeight: "700", color: colors.primaryDark, marginBottom: 16 },
  title: { fontSize: 28, fontWeight: "700", color: colors.text },
  hint: { fontSize: 14, color: colors.muted, marginBottom: 8 },
  alert: { padding: 12, borderRadius: 10, backgroundColor: colors.dangerLight, color: colors.danger, fontSize: 14 },
  label: { marginTop: 8, fontSize: 14, fontWeight: "600", color: colors.text },
  input: { height: 48, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, fontSize: 16, color: colors.text },
  captchaRow: { flexDirection: "row", gap: 10 },
  captchaInput: { flex: 1, letterSpacing: 2 },
  captchaImage: {
    width: 128,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.primaryLight,
  },
  captchaPicture: { width: "100%", height: "100%" },
  captchaFailed: { padding: 4, fontSize: 11, color: colors.muted, textAlign: "center" },
  submit: { height: 48, marginTop: 16, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: colors.primary },
  link: { fontWeight: "600", color: colors.primary },
  switchRow: { marginTop: 16, alignItems: "center" },
  disabled: { opacity: 0.6 },
  submitText: { fontSize: 16, fontWeight: "600", color: "#fff" },
  demo: { marginTop: 24, gap: 12 },
  demoTitle: { fontSize: 13, fontWeight: "500", color: colors.muted, textAlign: "center" },
  demoGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  demoItem: { width: "48%", flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12 },
  demoPicked: { borderColor: colors.primary, backgroundColor: "#eff6ff" },
  demoText: { flex: 1 },
  demoName: { fontSize: 14, fontWeight: "600", color: colors.text },
  demoUser: { fontSize: 12, color: colors.muted },
});
