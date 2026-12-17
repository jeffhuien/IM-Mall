// 注册页，对应 apps/web/src/pages/register.vue：界面按手机习惯重新排版，校验、文案和验证码规则与 Web 端相同。
// 注册成功后 auth store 进入已登录状态，路由自动进入标签页。
import { sendEmailCode } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, type TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CaptchaImage } from "../src/components/CaptchaImage";
import { Button } from "../src/components/ui/Button";
import { Icon } from "../src/components/ui/Icon";
import { IconButton } from "../src/components/ui/IconButton";
import { TextField } from "../src/components/ui/TextField";
import { describeError } from "../src/errors";
import { type RegisterField, fieldErrorsOf, normalize, passwordRuleOk, retryAfterOf, validators } from "../src/register";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/tokens";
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
    <SafeAreaView className="flex-1 bg-surface">
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1">
        <View className="h-[52px] flex-row items-center px-1">
          <IconButton icon="back" label="返回登录" onPress={backToLogin} strokeWidth={2.2} />
        </View>
        <ScrollView ref={scroll} contentContainerClassName="px-6 pb-10 pt-2" keyboardShouldPersistTaps="handled">
          <Text className="text-authTitle text-ink" accessibilityRole="header">
            注册账号
          </Text>
          <Text className="mt-1.5 text-control text-muted">注册成功后自动登录</Text>

          <View className="mt-6 gap-4">
            {error ? (
              <Text className="rounded-control border border-dangerBorder bg-dangerBg px-3 py-2.5 text-secondary text-dangerText" accessibilityRole="alert">
                {error}
              </Text>
            ) : null}

            <TextField
              label="用户名"
              value={username}
              onChangeText={text => {
                setUsername(normalize.username(text));
                clearFieldError("username");
              }}
              onBlur={() => validate(["username"])}
              error={errors.username}
              help="3–32 位小写字母、数字或下划线，输入大写会自动转为小写"
              placeholder="例如 alice_2026"
              maxLength={32}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
            />
            <TextField
              label="邮箱"
              value={email}
              onChangeText={text => {
                setEmail(text);
                clearFieldError("email");
              }}
              onBlur={() => validate(["email"])}
              error={errors.email}
              placeholder="name@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
            />
            <TextField
              label="图形验证码"
              value={captcha.code}
              onChangeText={text => {
                captcha.setCode(normalize.captcha(text));
                clearFieldError("captcha");
              }}
              onBlur={() => validate(["captcha"])}
              error={errors.captcha}
              help="发送邮箱验证码前需要先填写"
              placeholder="4 位字符"
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect={false}
              right={
                <CaptchaImage
                  captcha={captcha}
                  onRefresh={() => {
                    captcha.refresh();
                    clearFieldError("captcha");
                  }}
                />
              }
            />
            <TextField
              ref={codeInput}
              label="邮箱验证码"
              value={code}
              onChangeText={text => {
                setCode(normalize.code(text));
                clearFieldError("code");
              }}
              onBlur={() => validate(["code"])}
              error={errors.code}
              help={countdown > 0 && sentOnce ? "验证码已发送，请查收邮件（也请看看垃圾箱）" : undefined}
              placeholder="6 位数字"
              maxLength={6}
              keyboardType="number-pad"
              autoComplete="sms-otp"
              right={<Button label={sendLabel} variant="secondary" onPress={() => void sendCode()} disabled={countdown > 0} loading={sending} className="w-28 flex-none" />}
            />
            <View className="gap-1.5">
              <TextField
                label="密码"
                value={password}
                onChangeText={text => {
                  setPassword(text);
                  clearFieldError("password");
                }}
                onBlur={() => validate(["password"])}
                error={errors.password}
                placeholder="设置登录密码"
                maxLength={64}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="new-password"
              />
              <View className="flex-row items-center gap-1.5" accessibilityLabel={`5–20 位${passwordRuleOk(password) ? "（已满足）" : "（未满足）"}`}>
                {passwordRuleOk(password) ? <Icon name="check" size={14} color={colors.success} strokeWidth={2.4} /> : <View className="h-3 w-3 rounded-full border-2 border-subtle" />}
                <Text className={`text-caption ${passwordRuleOk(password) ? "text-success" : "text-subtle"}`}>5–20 位</Text>
              </View>
            </View>

            <Button label={submitting ? "注册中…" : "注册并登录"} onPress={() => void submit()} loading={submitting} className="mt-1" />
          </View>

          <Text className="mt-4 text-center text-secondary text-muted">
            已有账号？
            <Text className="font-semibold text-primary700" onPress={backToLogin}>
              去登录
            </Text>
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
