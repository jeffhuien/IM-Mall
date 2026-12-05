<script lang="ts">
// 由 ui-design/pages/profile.html 移植：模板、样式类与交互逻辑保持与原型一致。
// 昵称、用户名、邮箱、退出登录走真实接口；签名、性别等其余资料与各项设置暂无接口，只保存在本页内存中。

interface LocalProfile {
  sign: string;
  gender: string;
  birthday: string;
  region: string;
}

interface Device {
  id: number;
  name: string;
  icon: string;
  place: string;
  active: string;
  expires: string;
  current?: boolean;
}

// 暂无接口的资料：模块级保存，切换页面后仍在
const localProfile = reactive<LocalProfile>({ sign: "", gender: "", birthday: "", region: "" });

/** 邮箱脱敏：只露出用户名首尾各一个字符，如 a***e@example.com。 */
function maskEmail(email: string | null | undefined): string {
  if (!email) return "未绑定";
  const [name = "", domain = ""] = email.split("@");
  return (name.length <= 2 ? name.charAt(0) + "***" : name.charAt(0) + "***" + name.charAt(name.length - 1)) + "@" + domain;
}
</script>

<script setup lang="ts">
import { createUpload, type ProfileInput, uploadToStorage } from "@im-mall/api-client";
import type { FormInstance, FormItemRule, FormRules } from "element-plus";
import { canChangeWindowSize } from "~/platform";

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const { user } = storeToRefs(authStore);
const { updateProfile } = authStore;

// ---------- 应用外壳：显示尺寸、我的状态、发送快捷键（共享，见 stores/shell.ts） ----------
const shell = useShellStore();
const { winSize, sendMode, me } = storeToRefs(shell);
const sizes = WINDOW_SIZES;
const onMeCommand = useMeCommand();
function logout() {
  void onMeCommand("logout");
}

// ---------- 分区 ----------
const sections = [
  { value: "profile", label: "个人资料", icon: "User" },
  { value: "security", label: "账号与安全", icon: "Lock" },
  { value: "devices", label: "登录设备", icon: "Monitor" },
  { value: "notify", label: "消息通知", icon: "Bell" },
  { value: "privacy", label: "隐私", icon: "View" },
  { value: "general", label: "通用", icon: "Setting" },
  { value: "about", label: "关于", icon: "InfoFilled" },
];
const sectionOfHash = () => (sections.some(s => s.value === route.hash.slice(1)) ? route.hash.slice(1) : "profile");
const section = ref(sectionOfHash());
const mobileDetail = ref(window.innerWidth >= 768);
const currentSection = computed(() => sections.find(s => s.value === section.value) ?? sections[0]!);
function openSection(v: string) {
  section.value = v;
  mobileDetail.value = true;
  void router.replace({ hash: "#" + v });
}
// 导航栏“设置”跳到 #general 时本页不会重新创建，按地址栏的分区切换
watch(
  () => route.hash,
  () => {
    section.value = sectionOfHash();
    mobileDetail.value = true;
  },
);

// ---------- 个人资料 ----------
type ProfileForm = LocalProfile & { nickname: string; avatar: string };
const profile = reactive<ProfileForm>({ nickname: user.value?.displayName ?? "", ...localProfile, avatar: user.value?.avatarUrl ?? "" });
const draft = reactive<ProfileForm>({ ...profile });
const dirty = computed(() => (Object.keys(profile) as (keyof ProfileForm)[]).some(k => (profile[k] || "") !== (draft[k] || "")));
watch(
  () => user.value?.displayName,
  v => {
    if (v !== undefined && !dirty.value) {
      profile.nickname = v;
      draft.nickname = v;
    }
  },
);
const profileFormRef = ref<FormInstance>();
// 只校验一项：昵称去除首尾空白后不能为空（长度由输入框限制为 32）
const profileRules: FormRules = { nickname: [{ required: true, whitespace: true, message: "请输入昵称", trigger: "blur" }] };
const saving = ref(false);
const avatarInput = ref<HTMLInputElement>();
// 头像（docs/design/P2-01 4.2 节）：选中后在本地裁成正方形并压缩，保存时上传并设置。
const AVATAR_SIDE = 512;
const AVATAR_SOURCE_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** 新选的头像（已裁剪压缩），保存时上传；draft.avatar 是它的本地预览。 */
const avatarFile = ref<File | null>(null);
function releaseAvatarPreview() {
  if (draft.avatar.startsWith("blob:")) URL.revokeObjectURL(draft.avatar);
}
/** 居中裁成正方形，边长不超过 512px，优先 WebP（浏览器不支持时 toBlob 会退回 PNG）。 */
async function toAvatarFile(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const size = Math.min(AVATAR_SIDE, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.9));
  if (!blob) throw new Error("头像处理失败");
  return new File([blob], "avatar." + blob.type.split("/")[1], { type: blob.type });
}
async function onPickAvatar(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!AVATAR_SOURCE_TYPES.includes(file.type)) {
    toast("头像只支持 JPEG、PNG、WebP 图片", "warning");
    return;
  }
  try {
    const avatar = await toAvatarFile(file);
    releaseAvatarPreview();
    avatarFile.value = avatar;
    draft.avatar = URL.createObjectURL(avatar);
  } catch {
    toast("无法识别这张图片", "warning");
  }
}
function removeAvatar() {
  releaseAvatarPreview();
  avatarFile.value = null;
  draft.avatar = "";
}
/** 申请上传并直传 MinIO，返回 fileId。 */
async function uploadAvatar(file: File): Promise<string> {
  const ticket = await createUpload({ purpose: "avatar", fileName: file.name, contentType: file.type, size: file.size });
  await uploadToStorage(ticket.upload, file);
  return ticket.fileId;
}
async function saveProfile() {
  const ok = await profileFormRef.value?.validate().catch(() => false);
  if (!ok) return;
  saving.value = true;
  draft.nickname = draft.nickname.trim();
  try {
    // 昵称、头像保存到服务端（一次请求）；其余资料暂无接口，只更新本地
    const input: ProfileInput = {};
    if (draft.nickname !== profile.nickname) input.displayName = draft.nickname;
    if (draft.avatar !== profile.avatar) input.avatarFileId = avatarFile.value ? await uploadAvatar(avatarFile.value) : null;
    if (Object.keys(input).length) await updateProfile(input);
    releaseAvatarPreview();
    avatarFile.value = null;
    draft.avatar = user.value?.avatarUrl ?? "";
    Object.assign(profile, draft);
    Object.assign(localProfile, { sign: draft.sign, gender: draft.gender, birthday: draft.birthday, region: draft.region });
    toast("个人资料已保存", "success");
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    saving.value = false;
  }
}
function resetProfile() {
  releaseAvatarPreview();
  avatarFile.value = null;
  Object.assign(draft, profile);
  profileFormRef.value?.clearValidate();
}
onBeforeUnmount(releaseAvatarPreview);
const maskedEmail = computed(() => maskEmail(user.value?.email));
function copy(text: string) {
  if (navigator.clipboard)
    navigator.clipboard.writeText(text).then(
      () => toast("已复制", "success"),
      () => toast("复制失败", "error"),
    );
}

// ---------- 账号与安全 ----------
const pwChangedAt = ref("2026年11月4日");
const dialog = ref<"password" | "email" | null>(null);
const dialogBusy = ref(false);
const firstFieldRef = ref<{ focus: () => void }>();
const pwFormRef = ref<FormInstance>();
const emailFormRef = ref<FormInstance>();
const pw = reactive({ old: "", next: "", confirm: "" });
const matchPassword: FormItemRule["validator"] = (_rule, v: string, cb) => (v === pw.next ? cb() : cb(new Error("两次输入的密码不一致")));
const pwRules: FormRules = {
  old: [{ required: true, message: "请输入当前密码", trigger: "blur" }],
  next: [{ required: true, message: "请输入新密码", trigger: "blur" }],
  confirm: [{ trigger: "blur", validator: matchPassword }],
};
const em = reactive({ email: "", code: "" });
const emRules: FormRules = {
  email: [{ required: true, type: "email", message: "请输入正确的邮箱地址", trigger: "blur" }],
  code: [{ required: true, message: "请输入邮箱验证码", trigger: "blur" }],
};
function openDialog(name: "password" | "email") {
  Object.assign(pw, { old: "", next: "", confirm: "" });
  Object.assign(em, { email: "", code: "" });
  dialog.value = name;
  void nextTick(() => firstFieldRef.value?.focus());
}
async function savePassword() {
  const ok = await pwFormRef.value?.validate().catch(() => false);
  if (!ok) return;
  dialogBusy.value = true;
  setTimeout(() => {
    dialogBusy.value = false;
    dialog.value = null;
    pwChangedAt.value = "刚刚";
    devices.value = devices.value.filter(d => d.current);
    toast("密码已修改，其他设备已退出登录", "success");
  }, 700);
}
const countdown = ref(0);
const sendingCode = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;
async function sendCode() {
  const ok = await emailFormRef.value?.validateField("email").catch(() => false);
  if (!ok) return;
  sendingCode.value = true;
  setTimeout(() => {
    sendingCode.value = false;
    countdown.value = 60;
    clearInterval(timer);
    timer = setInterval(() => {
      countdown.value -= 1;
      if (countdown.value <= 0) clearInterval(timer);
    }, 1000);
    toast("验证码已发送到新邮箱", "success");
  }, 600);
}
async function saveEmail() {
  const ok = await emailFormRef.value?.validate().catch(() => false);
  if (!ok) return;
  dialogBusy.value = true;
  setTimeout(() => {
    dialogBusy.value = false;
    dialog.value = null;
    toast("邮箱已更换", "success");
  }, 700);
}
onBeforeUnmount(() => clearInterval(timer));

// ---------- 登录设备 ----------
const devices = ref<Device[]>([
  { id: 1, name: "Chrome · Windows", icon: "Monitor", place: "上海", active: "刚刚", expires: "12月10日", current: true },
  { id: 2, name: "Edge · Windows", icon: "Monitor", place: "上海", active: "2 天前", expires: "12月6日" },
  { id: 3, name: "Safari · iPhone", icon: "Iphone", place: "杭州", active: "11月3日", expires: "12月3日" },
]);
function kick(d: Device) {
  devices.value = devices.value.filter(x => x !== d);
  toast(d.name + " 已退出登录", "success");
}
function kickOthers() {
  devices.value = devices.value.filter(d => d.current);
  toast("其他设备已全部退出登录", "success");
}

// ---------- 通知 / 隐私 ----------
const notify = reactive({ enabled: true, preview: true, sound: true, group: true, friend: true, quiet: false, quietRange: ["23:00", "08:00"] });
function testNotify() {
  if (!notify.enabled) {
    toast("新消息通知已关闭", "warning");
    return;
  }
  ElNotification({ title: notify.preview ? "Bob" : "IM Mall", message: notify.preview ? "周六早上 9 点出发，记得带伞" : "你收到一条新消息", position: "bottom-right", duration: 3000 });
}
const privacy = reactive({ byNick: true, byUsername: true, addMode: "verify", presence: "friends", typing: true, readReceipt: true });

// ---------- 通用 ----------
function clearPrefs() {
  shell.resetPreferences();
  toast("本地缓存已清除", "success");
}
</script>

<template>
  <div class="contents page-profile">
    <!-- ===== 2. 设置分区 ===== -->
    <aside class="w-full flex-none flex-col border-r bg-white md:flex md:w-[260px]" :class="mobileDetail ? 'hidden' : 'flex'" aria-label="设置分区">
      <div class="flex items-center gap-3 border-b px-5 py-5">
        <span class="flex h-12 w-12 flex-none items-center justify-center overflow-hidden rounded-full bg-primary-100 text-lg font-bold text-primary-800" aria-hidden="true">
          <img v-if="profile.avatar" :src="profile.avatar" alt="" class="h-full w-full object-cover" />
          <template v-else>{{ profile.nickname.charAt(0) }}</template>
        </span>
        <span class="flex min-w-0 flex-col">
          <span class="truncate text-[15px] font-semibold">{{ profile.nickname }}</span>
          <span class="truncate text-xs text-subtle">@{{ me.username }}</span>
        </span>
      </div>
      <h1 class="sr-only">个人资料与设置</h1>
      <ul class="scroll-y flex-1 p-2">
        <li v-for="s in sections" :key="s.value">
          <button
            type="button"
            @click="openSection(s.value)"
            :aria-current="section === s.value ? 'page' : undefined"
            class="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] transition-colors"
            :class="section === s.value ? 'bg-primary-50 font-semibold text-primary-800' : 'text-ink hover:bg-slate-100'"
          >
            <el-icon :size="18" :class="section === s.value ? 'text-primary-700' : 'text-subtle'"><component :is="icons[s.icon]"></component></el-icon>
            <span class="flex-1">{{ s.label }}</span>
            <el-icon class="text-subtle md:hidden" aria-hidden="true"><arrow-right></arrow-right></el-icon>
          </button>
        </li>
      </ul>
      <div class="border-t p-3">
        <el-button class="w-full" :icon="icons.SwitchButton" @click="logout">退出登录</el-button>
      </div>
    </aside>

    <!-- ===== 3. 内容 ===== -->
    <main class="min-w-0 flex-1 flex-col md:flex" :class="mobileDetail ? 'flex' : 'hidden'">
      <header class="flex h-16 flex-none items-center gap-2 border-b px-3 md:px-8">
        <button type="button" class="icon-btn md:hidden" aria-label="返回设置分区" @click="mobileDetail = false">
          <el-icon :size="20"><arrow-left></arrow-left></el-icon>
        </button>
        <h2 class="text-[17px] font-semibold">{{ currentSection.label }}</h2>
      </header>

      <div class="scroll-y flex-1 px-4 py-6 md:px-8">
        <div class="mx-auto flex max-w-[680px] flex-col gap-6">
          <!-- 个人资料 -->
          <template v-if="section === 'profile'">
            <div class="card flex flex-col items-center gap-4 p-6 sm:flex-row">
              <span class="flex h-24 w-24 flex-none items-center justify-center overflow-hidden rounded-full bg-primary-100 text-3xl font-bold text-primary-800" aria-hidden="true">
                <img v-if="draft.avatar" :src="draft.avatar" alt="" class="h-full w-full object-cover" />
                <template v-else>{{ (draft.nickname.trim() || "A").charAt(0) }}</template>
              </span>
              <div class="flex flex-col items-center gap-2 sm:items-start">
                <p class="text-sm text-muted">支持 JPG、PNG，建议 400 × 400 以上</p>
                <div class="flex gap-2">
                  <el-button @click="avatarInput?.click()" :icon="icons.Upload">{{ draft.avatar ? "更换头像" : "上传头像" }}</el-button>
                  <el-button v-if="draft.avatar" link type="danger" @click="removeAvatar">移除</el-button>
                </div>
              </div>
              <input ref="avatarInput" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" aria-hidden="true" tabindex="-1" @change="onPickAvatar" />
            </div>

            <div class="card p-6">
              <el-form ref="profileFormRef" :model="draft" :rules="profileRules" label-position="top" size="large" @submit.prevent="saveProfile">
                <el-form-item label="昵称" prop="nickname">
                  <el-input v-model="draft.nickname" maxlength="32" show-word-limit placeholder="1–32 个字符，可以与他人重名"></el-input>
                </el-form-item>
                <el-form-item label="个性签名">
                  <el-input v-model="draft.sign" maxlength="60" show-word-limit placeholder="介绍一下自己"></el-input>
                </el-form-item>
                <div class="grid gap-x-4 sm:grid-cols-2">
                  <el-form-item label="性别">
                    <el-select v-model="draft.gender" placeholder="不展示" clearable class="w-full">
                      <el-option label="男" value="男"></el-option>
                      <el-option label="女" value="女"></el-option>
                      <el-option label="不展示" value=""></el-option>
                    </el-select>
                  </el-form-item>
                  <el-form-item label="生日">
                    <el-date-picker v-model="draft.birthday" type="date" placeholder="选择日期" value-format="YYYY-MM-DD" class="!w-full"></el-date-picker>
                  </el-form-item>
                </div>
                <el-form-item label="所在地区">
                  <el-input v-model="draft.region" maxlength="30" placeholder="例如 上海"></el-input>
                </el-form-item>
                <div class="flex flex-wrap items-center justify-end gap-3 border-t pt-5">
                  <span v-if="dirty" class="mr-auto text-[13px] text-warning">有未保存的修改</span>
                  <el-button :disabled="!dirty" @click="resetProfile">撤销修改</el-button>
                  <el-button type="primary" native-type="submit" :disabled="!dirty" :loading="saving">保存</el-button>
                </div>
              </el-form>
            </div>

            <div>
              <p class="sec-title">账号信息</p>
              <div class="card">
                <div class="row">
                  <div>
                    <p class="row-title">用户名</p>
                    <p class="row-desc">用于登录和被好友查找，不能修改</p>
                  </div>
                  <span class="flex items-center gap-1 font-mono text-sm"
                    >@{{ me.username }}
                    <button type="button" class="icon-btn !h-8 !min-w-8 text-subtle" aria-label="复制用户名" @click="copy(me.username)">
                      <el-icon><copy-document></copy-document></el-icon>
                    </button>
                  </span>
                </div>
                <div class="row">
                  <div>
                    <p class="row-title">注册邮箱</p>
                    <p class="row-desc">仅自己可见，不会展示给其他用户</p>
                  </div>
                  <span class="font-mono text-sm text-muted">{{ maskedEmail }}</span>
                </div>
              </div>
            </div>
          </template>

          <!-- 账号与安全 -->
          <template v-else-if="section === 'security'">
            <div class="card">
              <div class="row">
                <div>
                  <p class="row-title">登录密码</p>
                  <p class="row-desc">上次修改：{{ pwChangedAt }}</p>
                </div>
                <el-button @click="openDialog('password')">修改密码</el-button>
              </div>
              <div class="row">
                <div>
                  <p class="row-title">绑定邮箱</p>
                  <p class="row-desc">{{ maskedEmail }} · 可用于登录</p>
                </div>
                <el-button @click="openDialog('email')">更换邮箱</el-button>
              </div>
              <div class="row">
                <div>
                  <p class="row-title">登录验证</p>
                  <p class="row-desc">登录时需要输入图形验证码，连续失败会暂时限制登录</p>
                </div>
                <el-tag type="success" effect="plain">已开启</el-tag>
              </div>
            </div>
            <div>
              <p class="sec-title">危险操作</p>
              <div class="card">
                <div class="row">
                  <div>
                    <p class="row-title text-danger">注销账号</p>
                    <p class="row-desc">注销后好友关系、会话和聊天记录将被清除，且无法恢复</p>
                  </div>
                  <el-popconfirm
                    title="确定注销账号？此操作无法恢复"
                    confirm-button-text="注销"
                    cancel-button-text="取消"
                    confirm-button-type="danger"
                    width="240"
                    @confirm="toast('已提交注销申请，7 天内可撤销', 'success')"
                  >
                    <template #reference><el-button type="danger" plain>注销账号</el-button></template>
                  </el-popconfirm>
                </div>
              </div>
            </div>
          </template>

          <!-- 登录设备 -->
          <template v-else-if="section === 'devices'">
            <p class="text-sm leading-relaxed text-muted">每次登录会创建一个登录会话，有效期 30 天。发现陌生设备时请立即下线并修改密码。</p>
            <ul class="card">
              <li v-for="d in devices" :key="d.id" class="row">
                <div class="flex min-w-0 items-center gap-3">
                  <span class="flex h-10 w-10 flex-none items-center justify-center rounded-xl bg-slate-100 text-muted" aria-hidden="true"
                    ><el-icon :size="20"><component :is="icons[d.icon]"></component></el-icon
                  ></span>
                  <div class="min-w-0">
                    <p class="row-title flex flex-wrap items-center gap-2">{{ d.name }}<el-tag v-if="d.current" size="small" type="primary" effect="plain">本机</el-tag></p>
                    <p class="row-desc">{{ d.place }} · {{ d.current ? "当前在线" : "最近活跃 " + d.active }} · 有效期至 {{ d.expires }}</p>
                  </div>
                </div>
                <el-popconfirm v-if="!d.current" :title="'让 ' + d.name + ' 退出登录？'" confirm-button-text="下线" cancel-button-text="取消" width="240" @confirm="kick(d)">
                  <template #reference><el-button>下线</el-button></template>
                </el-popconfirm>
              </li>
            </ul>
            <el-popconfirm
              v-if="devices.length > 1"
              title="其他设备都将退出登录，确定？"
              confirm-button-text="全部下线"
              cancel-button-text="取消"
              confirm-button-type="danger"
              width="240"
              @confirm="kickOthers"
            >
              <template #reference><el-button type="danger" plain class="self-start">退出其他所有设备</el-button></template>
            </el-popconfirm>
          </template>

          <!-- 消息通知 -->
          <template v-else-if="section === 'notify'">
            <div class="card">
              <div class="row">
                <div>
                  <p id="n1" class="row-title">新消息通知</p>
                  <p class="row-desc">收到消息时显示桌面通知</p>
                </div>
                <el-switch v-model="notify.enabled" aria-labelledby="n1"></el-switch>
              </div>
              <div class="row">
                <div>
                  <p id="n2" class="row-title">通知显示消息内容</p>
                  <p class="row-desc">关闭后只显示“你收到一条新消息”</p>
                </div>
                <el-switch v-model="notify.preview" :disabled="!notify.enabled" aria-labelledby="n2"></el-switch>
              </div>
              <div class="row">
                <div><p id="n3" class="row-title">提示音</p></div>
                <el-switch v-model="notify.sound" :disabled="!notify.enabled" aria-labelledby="n3"></el-switch>
              </div>
              <div class="row">
                <div>
                  <p id="n4" class="row-title">群消息通知</p>
                  <p class="row-desc">已设为免打扰的群不受影响</p>
                </div>
                <el-switch v-model="notify.group" :disabled="!notify.enabled" aria-labelledby="n4"></el-switch>
              </div>
              <div class="row">
                <div><p id="n5" class="row-title">好友申请通知</p></div>
                <el-switch v-model="notify.friend" :disabled="!notify.enabled" aria-labelledby="n5"></el-switch>
              </div>
            </div>
            <div class="card">
              <div class="row">
                <div>
                  <p id="n6" class="row-title">免打扰时段</p>
                  <p class="row-desc">时段内不弹出通知、不播放提示音</p>
                </div>
                <el-switch v-model="notify.quiet" aria-labelledby="n6"></el-switch>
              </div>
              <div v-if="notify.quiet" class="row">
                <span class="row-title">时间</span>
                <el-time-picker
                  v-model="notify.quietRange"
                  is-range
                  format="HH:mm"
                  value-format="HH:mm"
                  range-separator="至"
                  start-placeholder="开始"
                  end-placeholder="结束"
                  class="!w-[240px]"
                ></el-time-picker>
              </div>
            </div>
            <el-button class="self-start" :icon="icons.Bell" @click="testNotify">发送一条测试通知</el-button>
          </template>

          <!-- 隐私 -->
          <template v-else-if="section === 'privacy'">
            <div>
              <p class="sec-title">谁可以找到我</p>
              <div class="card">
                <div class="row">
                  <div><p id="p1" class="row-title">允许通过昵称搜索到我</p></div>
                  <el-switch v-model="privacy.byNick" aria-labelledby="p1"></el-switch>
                </div>
                <div class="row">
                  <div><p id="p2" class="row-title">允许通过用户名搜索到我</p></div>
                  <el-switch v-model="privacy.byUsername" aria-labelledby="p2"></el-switch>
                </div>
                <div class="row">
                  <div>
                    <p class="row-title">通过邮箱查找</p>
                    <p class="row-desc">为保护隐私，任何人都无法通过邮箱找到你</p>
                  </div>
                  <el-tag type="info" effect="plain">不支持</el-tag>
                </div>
              </div>
            </div>
            <div>
              <p class="sec-title">加好友方式</p>
              <div class="card p-5">
                <el-radio-group v-model="privacy.addMode" class="!flex !flex-col !items-start gap-3" aria-label="加好友方式">
                  <el-radio value="verify">需要我验证</el-radio>
                  <el-radio value="any">允许任何人直接添加</el-radio>
                  <el-radio value="none">不允许任何人添加</el-radio>
                </el-radio-group>
              </div>
            </div>
            <div>
              <p class="sec-title">在线状态</p>
              <div class="card">
                <div class="row">
                  <div><p class="row-title">谁能看到我的在线状态</p></div>
                  <el-select v-model="privacy.presence" class="!w-[140px]" aria-label="谁能看到我的在线状态">
                    <el-option label="所有人" value="all"></el-option>
                    <el-option label="仅好友" value="friends"></el-option>
                    <el-option label="所有人都不可见" value="none"></el-option>
                  </el-select>
                </div>
                <div class="row">
                  <div>
                    <p id="p3" class="row-title">显示“正在输入”</p>
                    <p class="row-desc">关闭后对方看不到你的输入状态，你也看不到对方的</p>
                  </div>
                  <el-switch v-model="privacy.typing" aria-labelledby="p3"></el-switch>
                </div>
                <div class="row">
                  <div>
                    <p id="p4" class="row-title">发送已读回执</p>
                    <p class="row-desc">关闭后对方看不到你是否已读</p>
                  </div>
                  <el-switch v-model="privacy.readReceipt" aria-labelledby="p4"></el-switch>
                </div>
              </div>
            </div>
            <div class="card">
              <a href="/friends" class="row hover:bg-slate-50">
                <div>
                  <p class="row-title">黑名单</p>
                  <p class="row-desc">黑名单中的人无法给你发消息和好友申请</p>
                </div>
                <span class="flex items-center gap-1 text-sm text-subtle"
                  >1 人<el-icon><arrow-right></arrow-right></el-icon
                ></span>
              </a>
            </div>
          </template>

          <!-- 通用 -->
          <template v-else-if="section === 'general'">
            <div v-if="canChangeWindowSize">
              <p class="sec-title">显示尺寸</p>
              <div class="card p-5">
                <p class="mb-3 text-[13px] text-subtle">界面在浏览器中的显示大小，浏览器宽度 ≥ 1024px 时生效</p>
                <el-radio-group v-model="winSize" aria-label="显示尺寸" class="!grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <el-radio v-for="s in sizes" :key="s.value" :value="s.value" border class="size-radio">
                    <span class="flex w-full items-center justify-between gap-3">
                      <span class="font-medium">{{ s.label }}</span>
                      <span class="font-mono text-xs text-subtle">{{ s.desc }}</span>
                    </span>
                  </el-radio>
                </el-radio-group>
              </div>
            </div>
            <div>
              <p class="sec-title">聊天</p>
              <div class="card">
                <div class="row">
                  <div>
                    <p class="row-title">发送消息</p>
                    <p class="row-desc">与聊天输入框里的设置同步</p>
                  </div>
                  <el-select v-model="sendMode" class="!w-[180px]" aria-label="发送消息快捷键">
                    <el-option label="按 Enter 发送" value="enter"></el-option>
                    <el-option label="按 Ctrl + Enter 发送" value="ctrl"></el-option>
                  </el-select>
                </div>
                <div class="row">
                  <div>
                    <p class="row-title">清除本地缓存</p>
                    <p class="row-desc">清除本浏览器保存的界面偏好，不影响聊天记录</p>
                  </div>
                  <el-popconfirm title="清除后显示尺寸等偏好恢复默认，确定？" confirm-button-text="清除" cancel-button-text="取消" width="240" @confirm="clearPrefs">
                    <template #reference><el-button>清除</el-button></template>
                  </el-popconfirm>
                </div>
              </div>
            </div>
          </template>

          <!-- 关于 -->
          <template v-else>
            <div class="card flex flex-col items-center gap-3 p-8 text-center">
              <span class="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-600" aria-hidden="true">
                <svg class="h-7 w-7 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path>
                  <path d="M8.5 12h.01M12 12h.01M15.5 12h.01"></path>
                </svg>
              </span>
              <p class="font-display text-xl font-semibold">IM Mall</p>
              <p class="text-sm text-subtle">Web 版 · 在线演示</p>
              <p class="max-w-[440px] text-sm leading-relaxed text-muted">学习型演示项目：自研即时通讯，商城由 MKSaas 提供。演示数据对所有访客可见，请勿填写真实敏感信息。</p>
            </div>
            <div class="card">
              <button type="button" class="row w-full text-left hover:bg-slate-50" @click="toast('当前已是最新版本', 'success')">
                <span class="row-title">检查更新</span><el-icon class="text-subtle"><arrow-right></arrow-right></el-icon>
              </button>
            </div>
          </template>
        </div>
      </div>
    </main>

    <!-- ===== 弹窗：修改密码 / 更换邮箱（覆盖应用窗口） ===== -->
    <transition name="fade">
      <div v-if="dialog" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="dialog = null" @keydown.esc="dialog = null">
        <div role="dialog" aria-modal="true" aria-labelledby="dlg-title" class="flex w-full max-w-[440px] flex-col gap-5 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]">
          <div class="flex items-start justify-between gap-3">
            <h3 id="dlg-title" class="text-lg font-semibold">{{ dialog === "password" ? "修改密码" : "更换邮箱" }}</h3>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="dialog = null">
              <el-icon :size="18"><close></close></el-icon>
            </button>
          </div>

          <!-- 修改密码：只校验必填、两次输入一致 -->
          <el-form v-if="dialog === 'password'" ref="pwFormRef" :model="pw" :rules="pwRules" label-position="top" size="large" @submit.prevent="savePassword">
            <el-form-item label="当前密码" prop="old">
              <el-input ref="firstFieldRef" v-model="pw.old" type="password" show-password autocomplete="current-password"></el-input>
            </el-form-item>
            <el-form-item label="新密码" prop="next">
              <el-input v-model="pw.next" type="password" show-password autocomplete="new-password" placeholder="5–20 位"></el-input>
            </el-form-item>
            <el-form-item label="确认新密码" prop="confirm">
              <el-input v-model="pw.confirm" type="password" show-password autocomplete="new-password"></el-input>
            </el-form-item>
            <p class="-mt-1 mb-4 text-xs text-subtle">修改后其他设备会退出登录，需要用新密码重新登录。</p>
            <div class="flex justify-end gap-2">
              <el-button @click="dialog = null">取消</el-button>
              <el-button type="primary" native-type="submit" :loading="dialogBusy">确认修改</el-button>
            </div>
          </el-form>

          <!-- 更换邮箱：只校验邮箱格式、验证码必填 -->
          <el-form v-else ref="emailFormRef" :model="em" :rules="emRules" label-position="top" size="large" @submit.prevent="saveEmail">
            <el-form-item label="新邮箱" prop="email">
              <el-input ref="firstFieldRef" v-model="em.email" type="email" autocomplete="email" placeholder="name@example.com"></el-input>
            </el-form-item>
            <el-form-item label="邮箱验证码" prop="code">
              <div class="flex w-full gap-2.5">
                <el-input v-model="em.code" maxlength="6" inputmode="numeric" placeholder="6 位数字" class="min-w-0 flex-1"></el-input>
                <el-button class="!w-32 flex-none !text-sm" :type="countdown > 0 ? 'info' : 'primary'" plain :disabled="countdown > 0" :loading="sendingCode" @click="sendCode">{{
                  countdown > 0 ? countdown + " 秒后重发" : "发送验证码"
                }}</el-button>
              </div>
            </el-form-item>
            <div class="flex justify-end gap-2">
              <el-button @click="dialog = null">取消</el-button>
              <el-button type="primary" native-type="submit" :loading="dialogBusy">确认更换</el-button>
            </div>
          </el-form>
        </div>
      </div>
    </transition>
  </div>
</template>
