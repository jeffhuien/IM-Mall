<script setup lang="ts">
// 开发用的上传测试页（docs/design/P2-01 4.1、5.1、5.2 节）：申请上传 → 直传 MinIO → 发送图片/文件消息，
// 并演示 MinIO 拒绝篡改的表单。
// 只在开发环境可用；业务页面（聊天输入区、资料页）接入后删除本页。
import type { ConversationSummary, FilePurpose, UploadTicket } from "@im-mall/api-client";
import { ApiError, createUpload, listConversations, StorageUploadError, uploadToStorage } from "@im-mall/api-client";

const isDev = import.meta.env.DEV;

type LogLevel = "info" | "ok" | "error";
interface LogLine {
  at: string;
  level: LogLevel;
  text: string;
}

const purpose = ref<FilePurpose>("image");
const conversations = ref<ConversationSummary[]>([]);
const conversationId = ref<string>("");
const file = ref<File | null>(null);
const previewUrl = ref<string | null>(null);
const ticket = ref<UploadTicket | null>(null);
/** 已成功直传 MinIO、可以发送的文件（第 3 步引用它）。 */
const uploaded = ref<{ fileId: string; purpose: FilePurpose; conversationId: string } | null>(null);
const socketStore = useSocketStore();
const progress = ref(0);
const busy = ref(false);
const logs = ref<LogLine[]>([]);

const needsConversation = computed(() => purpose.value !== "avatar");
const accept = computed(() => (purpose.value === "file" ? "" : purpose.value === "avatar" ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,image/gif"));

function log(level: LogLevel, text: string) {
  logs.value.unshift({ at: new Date().toLocaleTimeString(), level, text });
}

function describe(error: unknown): string {
  if (error instanceof ApiError) {
    const fields = (error.data as { fields?: { field: string; msg: string }[] } | null)?.fields;
    const detail = fields?.map(item => `${item.field}：${item.msg}`).join("；");
    return `API ${error.code} ${error.message}${detail ? `（${detail}）` : ""}`;
  }
  if (error instanceof StorageUploadError) {
    const reason = /<Message>(.*?)<\/Message>/.exec(error.body)?.[1];
    return `MinIO ${error.status || "网络错误"}${reason ? `：${reason}` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function onPick(event: Event) {
  const input = event.target as HTMLInputElement;
  file.value = input.files?.[0] ?? null;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = file.value?.type.startsWith("image/") ? URL.createObjectURL(file.value) : null;
  ticket.value = null;
  uploaded.value = null;
  progress.value = 0;
}

async function loadConversations() {
  try {
    conversations.value = await listConversations();
    if (!conversationId.value && conversations.value[0]) conversationId.value = conversations.value[0].id;
  } catch (error) {
    log("error", `读取会话失败：${describe(error)}`);
  }
}

/** 第 1 步：向 API 申请上传。 */
async function requestTicket(): Promise<UploadTicket | null> {
  if (!file.value) {
    log("error", "先选择文件");
    return null;
  }
  try {
    const result = await createUpload({
      purpose: purpose.value,
      conversationId: needsConversation.value ? conversationId.value || null : null,
      fileName: file.value.name,
      contentType: file.value.type,
      size: file.value.size,
    });
    ticket.value = result;
    log("ok", `申请成功：fileId=${result.fileId}，对象 ${objectPath(result)}，Content-Type ${result.upload.headers["Content-Type"]}，${new Date(result.expiresAt).toLocaleTimeString()} 过期`);
    return result;
  } catch (error) {
    log("error", `申请失败：${describe(error)}`);
    return null;
  }
}

/** 预签名地址里的对象路径（/{存储桶}/{对象名}）。 */
const objectPath = (target: UploadTicket) => new URL(target.upload.url).pathname;

/** 第 2 步：PUT 直传对象存储。成功返回 true。 */
async function upload(target: UploadTicket, body: Blob, label = "上传"): Promise<boolean> {
  progress.value = 0;
  try {
    let t = await uploadToStorage(target.upload, body, (loaded, total) => (progress.value = Math.round((loaded / total) * 100)));
    console.log(t);

    log("ok", `${label}成功（${formatSize(body.size)}），对象在 ${objectPath(target)}`);
    return true;
  } catch (error) {
    log("error", `${label}失败：${describe(error)}`);
    return false;
  }
}

async function run() {
  busy.value = true;
  uploaded.value = null;
  try {
    const result = await requestTicket();
    if (result && file.value && (await upload(result, file.value)) && purpose.value !== "avatar") {
      uploaded.value = { fileId: result.fileId, purpose: purpose.value, conversationId: conversationId.value };
    }
  } finally {
    busy.value = false;
  }
}

/** 第 3 步：经 Socket.IO 发送引用该文件的消息。图片要带宽高（只用于排版），在浏览器里读出。 */
async function sendToConversation() {
  const target = uploaded.value;
  if (!target || !file.value) return;
  busy.value = true;
  const base = { conversationId: target.conversationId, clientMessageId: crypto.randomUUID() };
  try {
    let message;
    if (target.purpose === "image") {
      const bitmap = await createImageBitmap(file.value);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      message = await socketStore.sendMessage({ ...base, type: "image", fileId: target.fileId, ...size });
    } else {
      message = await socketStore.sendMessage({ ...base, type: "file", fileId: target.fileId });
    }
    uploaded.value = null;
    log(
      "ok",
      `发送成功：seq=${message.seq}，${message.type}，${message.file?.width ? `${message.file.width}×${message.file.height}，` : ""}下载地址 ${message.file?.url ? new Date(message.file.urlExpiresAt!).toLocaleTimeString() + " 过期" : "无（存储未开启）"}`,
    );
  } catch (error) {
    log("error", `发送失败：${describe(error)}`);
  } finally {
    busy.value = false;
  }
}

/** 用已申请的地址做篡改：签名不符，都应该被存储端拒绝（403）。 */
async function tamper(kind: "bigger" | "type" | "key") {
  if (!ticket.value || !file.value) {
    log("error", "先申请一次上传");
    return;
  }
  busy.value = true;
  const form = { ...ticket.value.upload, headers: { ...ticket.value.upload.headers } };
  let body: Blob = file.value;
  if (kind === "bigger") body = new Blob([file.value, new Uint8Array(1)]);
  if (kind === "type") form.headers["Content-Type"] = "text/html";
  if (kind === "key") form.url = form.url.replace(/\/tmp\/[^/?]+\?/, "/avatars/evil?");
  const label = { bigger: "篡改：比声明大 1 字节", type: "篡改：Content-Type 改为 text/html", key: "篡改：对象名改为 avatars/evil" }[kind];
  try {
    await upload({ ...ticket.value, upload: form }, body, label);
  } finally {
    busy.value = false;
  }
}

onMounted(loadConversations);
onBeforeUnmount(() => previewUrl.value && URL.revokeObjectURL(previewUrl.value));
watch(purpose, () => {
  ticket.value = null;
  uploaded.value = null;
});
</script>

<template>
  <div class="h-full overflow-auto p-6">
    <div v-if="!isDev" class="text-muted">上传测试页只在开发环境可用。</div>
    <div v-else class="mx-auto max-w-3xl flex flex-col gap-5">
      <div>
        <h1 class="text-xl font-semibold">上传测试</h1>
        <p class="mt-1 text-sm text-muted">
          申请上传（POST /api/v1/uploads）→ 浏览器 PUT 直传对象存储（MinIO 或 R2）→ 发送消息（message.send 带 fileId，在聊天页查看）。用本地 MinIO 时必须用 http://localhost:5173 打开，地址要与
          STORAGE_PUBLIC_URL 一致；用 R2 时存储桶的 CORS 要允许本页的来源。
        </p>
      </div>

      <el-form label-width="88px">
        <el-form-item label="用途">
          <el-radio-group v-model="purpose">
            <el-radio-button value="image">图片消息</el-radio-button>
            <el-radio-button value="file">文件消息</el-radio-button>
            <el-radio-button value="avatar">头像</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="needsConversation" label="会话">
          <div class="flex w-full gap-2">
            <el-select v-model="conversationId" placeholder="选择会话（为空时测试 422）" clearable class="flex-1">
              <el-option v-for="item in conversations" :key="item.id" :label="`${item.title ?? item.peer?.displayName ?? item.id}（${item.type}）`" :value="item.id" />
            </el-select>
            <el-button @click="loadConversations">刷新</el-button>
          </div>
        </el-form-item>
        <el-form-item label="文件">
          <div class="flex flex-col gap-2">
            <input type="file" :accept="accept" @change="onPick" />
            <span v-if="file" class="text-sm text-muted">{{ file.name }} · {{ formatSize(file.size) }} · {{ file.type || "（浏览器未识别类型）" }}</span>
            <img v-if="previewUrl" :src="previewUrl" class="max-h-40 max-w-60 rounded object-contain" alt="本地预览" />
          </div>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="busy" :disabled="!file" @click="run">① 申请并上传</el-button>
          <el-button type="success" :loading="busy" :disabled="!uploaded" @click="sendToConversation">② 发送到会话</el-button>
        </el-form-item>
        <el-form-item v-if="progress > 0" label="进度">
          <el-progress :percentage="progress" class="w-full" />
        </el-form-item>
        <el-form-item label="篡改测试">
          <div class="flex flex-wrap gap-2">
            <el-button :disabled="!ticket || busy" @click="tamper('bigger')">超出声明大小</el-button>
            <el-button :disabled="!ticket || busy" @click="tamper('type')">改 Content-Type</el-button>
            <el-button :disabled="!ticket || busy" @click="tamper('key')">改对象名</el-button>
          </div>
        </el-form-item>
      </el-form>

      <div>
        <div class="mb-2 flex items-center justify-between">
          <h2 class="font-semibold">日志</h2>
          <el-button text size="small" @click="logs = []">清空</el-button>
        </div>
        <ul class="flex flex-col gap-1 text-sm font-mono">
          <li v-for="(line, index) in logs" :key="index" :class="{ 'text-green-600': line.level === 'ok', 'text-red-500': line.level === 'error' }">
            <span class="text-muted">{{ line.at }}</span> {{ line.text }}
          </li>
          <li v-if="!logs.length" class="text-muted">暂无</li>
        </ul>
      </div>
    </div>
  </div>
</template>
