// 注册页，对应 apps/web/src/pages/register.vue：界面按手机习惯重新排版，校验、文案和验证码规则与 Web 端相同。
// 注册成功后 auth store 进入已登录状态，路由自动进入标签页。
import { sendEmailCode } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { describeError } from "../src/errors";
import { type RegisterField, fieldErrorsOf, normalize, passwordRuleOk, retryAfterOf, validators } from "../src/register";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/theme";
import { useCaptcha } from "../src/useCaptcha";

type Errors = Partial<Record<RegisterField, string>>;

export default function RegisterScreen() {
  const router = useRouter();
  const register = useAuthStore(state => state.register);
  const captcha = useCaptcha();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const codeInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  // 校验错误和服务端返回的字段错误都显示在对应输入框下；该字段被修改后清除。
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [sentOnce, setSentOnce] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // 倒计时：每秒减一，到 0 停止；页面卸载时自动取消。
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const values: Record<RegisterField, string> = { username, email, captcha: captcha.code, code, password };

  const clearFieldError = (field: RegisterField) => setErrors(prev => ({ ...prev, [field]: undefined }));

  /** 校验这些字段，错误标在输入框下；全部通过返回 true。 */
  function validate(fields: RegisterField[]): boolean {
    const next: Errors = {};
    for (const field of fields) next[field] = validators[field](values[field]) || undefined;
    setErrors(prev => ({ ...prev, ...next }));
    return fields.every(field => !next[field]);
  }

  // 页面顶部的整体提示；滚到顶部才看得到。
  function showError(message: string) {
    setError(message);
    scroll.current?.scrollTo({ y: 0, animated: true });
  }

  /** 能对应到输入框的服务端错误标在输入框下并返回 true；否则返回 false，由调用方整体提示。 */
  function showFieldErrors(e: unknown): boolean {
    const fieldErrors = fieldErrorsOf(e);
    setErrors(prev => ({ ...prev, ...fieldErrors }));
    return Object.keys(fieldErrors).length > 0;
  }

  async function sendCode() {
    setError("");
    // 发送前需要有效邮箱和图形验证码
    if (!validate(["email", "captcha"])) return;
    setSending(true);
    try {
      await sendEmailCode(email.trim(), captcha.answer());
      captcha.refresh();
      setSentOnce(true);
      setCountdown(60);
      codeInput.current?.focus();
    } catch (e) {
      // 图形验证码校验一次即作废（无论对错），失败后也换一张。
      captcha.refresh();
      // 后端超限时会返回需等待的秒数，直接从该秒数开始倒计时。
      const retryAfter = retryAfterOf(e);
      if (retryAfter) setCountdown(retryAfter);
      if (!showFieldErrors(e)) showError(describeError(e));
    } finally {
      setSending(false);
    }
  }

  async function submit() {
    setError("");
    // 图形验证码只在发送邮箱验证码时使用，提交注册时不校验它（发送后它已作废并被清空）。
    if (!validate(["username", "email", "code", "password"])) return;
    setSubmitting(true);
    try {
      await register({ username, email: email.trim(), code, password });
    } catch (e) {
      if (showFieldErrors(e)) {
        if (fieldErrorsOf(e).code) codeInput.current?.focus();
      } else {
        showError(describeError(e));
      }
      setSubmitting(false);
    }
  }

  const backToLogin = () => (router.canGoBack() ? router.back() : router.replace("/login"));

  const sendLabel = sending ? "发送中…" : countdown > 0 ? `${countdown} 秒后重发` : sentOnce ? "重新发送" : "发送验证码";

  return (
    <SafeAreaView style={styles.page}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.page}>
        <ScrollView ref={scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.brand}>IM Mall</Text>
          <Text style={styles.title}>创建账号</Text>
          <Text style={styles.hint}>
            已有账号？
            <Text style={styles.link} onPress={backToLogin}>
              去登录
            </Text>
          </Text>

          {error ? (
            <Text style={styles.alert} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}

          <Text style={styles.label}>用户名</Text>
          <TextInput
            style={[styles.input, errors.username && styles.inputError]}
            value={username}
            onChangeText={text => {
              setUsername(normalize.username(text));
              clearFieldError("username");
            }}
            onBlur={() => validate(["username"])}
            placeholder="例如 alice_2026"
            maxLength={32}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
          />
          <FieldMessage error={errors.username} help="3–32 位小写字母、数字或下划线，输入大写会自动转为小写" />

          <Text style={styles.label}>邮箱</Text>
          <TextInput
            style={[styles.input, errors.email && styles.inputError]}
            value={email}
            onChangeText={text => {
              setEmail(text);
              clearFieldError("email");
            }}
            onBlur={() => validate(["email"])}
            placeholder="name@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
          />
          <FieldMessage error={errors.email} />

          <Text style={styles.label}>图形验证码</Text>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, styles.rowInput, styles.captchaInput, errors.captcha && styles.inputError]}
              value={captcha.code}
              onChangeText={text => {
                captcha.setCode(normalize.captcha(text));
                clearFieldError("captcha");
              }}
              onBlur={() => validate(["captcha"])}
              placeholder="4 位字符"
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <Pressable
              style={styles.captchaImage}
              onPress={() => {
                captcha.refresh();
                clearFieldError("captcha");
              }}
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
          <FieldMessage error={errors.captcha} help="发送邮箱验证码前需要先填写" />

          <Text style={styles.label}>邮箱验证码</Text>
          <View style={styles.row}>
            <TextInput
              ref={codeInput}
              style={[styles.input, styles.rowInput, styles.codeInput, errors.code && styles.inputError]}
              value={code}
              onChangeText={text => {
                setCode(normalize.code(text));
                clearFieldError("code");
              }}
              onBlur={() => validate(["code"])}
              placeholder="6 位数字"
              maxLength={6}
              keyboardType="number-pad"
              autoComplete="sms-otp"
            />
            <Pressable style={[styles.sendButton, (countdown > 0 || sending) && styles.sendDisabled]} onPress={() => void sendCode()} disabled={countdown > 0 || sending} accessibilityRole="button">
              <Text style={[styles.sendText, (countdown > 0 || sending) && styles.sendTextDisabled]}>{sendLabel}</Text>
            </Pressable>
          </View>
          <FieldMessage error={errors.code} help={countdown > 0 && sentOnce ? "验证码已发送，请查收邮件（也请看看垃圾箱）" : undefined} />

          <Text style={styles.label}>密码</Text>
          <TextInput
            style={[styles.input, errors.password && styles.inputError]}
            value={password}
            onChangeText={text => {
              setPassword(text);
              clearFieldError("password");
            }}
            onBlur={() => validate(["password"])}
            placeholder="设置登录密码"
            maxLength={64}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
          />
          <FieldMessage error={errors.password} />
          <Text style={[styles.rule, passwordRuleOk(password) && styles.ruleOk]}>{passwordRuleOk(password) ? "✓" : "○"} 5–20 位</Text>

          <Pressable style={[styles.submit, submitting && styles.disabled]} onPress={() => void submit()} disabled={submitting} accessibilityRole="button">
            <Text style={styles.submitText}>{submitting ? "注册中…" : "注册并登录"}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** 输入框下方：有错误显示错误（红色），否则显示辅助说明（灰色）。 */
function FieldMessage({ error, help }: { error?: string; help?: string }) {
  if (error)
    return (
      <Text style={styles.fieldError} accessibilityRole="alert">
        {error}
      </Text>
    );
  return help ? <Text style={styles.help}>{help}</Text> : null;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: 24, gap: 8 },
  brand: { fontSize: 20, fontWeight: "700", color: colors.primaryDark, marginBottom: 16 },
  title: { fontSize: 28, fontWeight: "700", color: colors.text },
  hint: { fontSize: 14, color: colors.muted, marginBottom: 8 },
  link: { fontWeight: "600", color: colors.primary },
  alert: { padding: 12, borderRadius: 10, backgroundColor: colors.dangerLight, color: colors.danger, fontSize: 14 },
  label: { marginTop: 8, fontSize: 14, fontWeight: "600", color: colors.text },
  input: { height: 48, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, fontSize: 16, color: colors.text },
  inputError: { borderColor: colors.danger },
  help: { fontSize: 12, color: colors.muted },
  fieldError: { fontSize: 13, color: colors.danger },
  row: { flexDirection: "row", gap: 10 },
  rowInput: { flex: 1 },
  captchaInput: { letterSpacing: 2 },
  codeInput: { letterSpacing: 4 },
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
  sendButton: { width: 128, height: 48, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.primary, borderRadius: 10 },
  sendDisabled: { borderColor: colors.border },
  sendText: { fontSize: 14, fontWeight: "600", color: colors.primary },
  sendTextDisabled: { color: colors.muted },
  rule: { fontSize: 13, color: colors.muted },
  ruleOk: { color: colors.success },
  submit: { height: 48, marginTop: 16, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: colors.primary },
  disabled: { opacity: 0.6 },
  submitText: { fontSize: 16, fontWeight: "600", color: "#fff" },
});
