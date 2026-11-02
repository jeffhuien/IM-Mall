<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { io, type Socket } from "socket.io-client";

type ChatMessage = {
  id: string;
  sender_id: string;
  body: string;
  created_at: string;
};

const userId = ref("alice");
const draft = ref("");
const connectionStatus = ref("未连接");
const sseStatus = ref("连接中");
const messages = ref<ChatMessage[]>([]);
const events = ref<string[]>([]);
const mallFrame = ref("");
const socketIoStatus = ref("未连接");
const socketIoMessages = ref<string[]>([]);

let socket: WebSocket | null = null;
let socketIo: Socket | null = null;
let eventSource: EventSource | null = null;
const conversationId = "demo";

function connectChat() {
  socket?.close();
  const scheme = location.protocol === "https:" ? "wss://" : "ws://";
  const query =
    "?conversation_id=" +
    encodeURIComponent(conversationId) +
    "&user_id=" +
    encodeURIComponent(userId.value);
  socket = new WebSocket(scheme + location.host + "/ws/im" + query);
  connectionStatus.value = "连接中";
  socket.onopen = () => {
    connectionStatus.value = "已连接";
  };
  socket.onclose = () => {
    connectionStatus.value = "已断开";
  };
  socket.onerror = () => {
    connectionStatus.value = "连接错误";
  };
  socket.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === "chat.message") {
      const incoming = payload.data as ChatMessage;
      if (!messages.value.some((item) => item.id === incoming.id)) {
        messages.value.push(incoming);
      }
    }
  };
}

async function loadHistory() {
  const response = await fetch("/api/conversations/" + conversationId + "/messages");
  if (!response.ok) throw new Error("读取历史消息失败：" + response.status);
  messages.value = await response.json();
}

function sendMessage() {
  const body = draft.value.trim();
  if (!body || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({
      type: "chat.send",
      client_message_id: crypto.randomUUID(),
      body,
    }),
  );
  draft.value = "";
}

function connectSocketIo() {
  socketIo?.disconnect();
  socketIo = io(location.origin, { path: "/socket.io" });
  socketIoStatus.value = "连接中";
  socketIo.on("connect", () => {
    socketIoStatus.value = "已连接";
    socketIo?.emit("join_conversation", { conversation_id: conversationId });
  });
  socketIo.on("disconnect", () => {
    socketIoStatus.value = "已断开";
  });
  socketIo.on("chat_message", (event: { user_id: string; content: string }) => {
    socketIoMessages.value.unshift(event.user_id + "：" + event.content);
  });
}

function sendSocketIoMessage() {
  const body = draft.value.trim();
  if (!body || !socketIo?.connected) return;
  socketIo.emit("chat_send", {
    conversation_id: conversationId,
    user_id: userId.value,
    content: body,
  });
  draft.value = "";
}

async function openMall() {
  const response = await fetch("/api/mall/launch", {
    method: "POST",
    headers: { "X-Demo-User": userId.value },
  });
  if (!response.ok) throw new Error("商城演示服务不可用：" + response.status);
  const result = await response.json();
  mallFrame.value = result.iframe_url;
}

function startEvents() {
  eventSource?.close();
  eventSource = new EventSource("/events?user_id=" + encodeURIComponent(userId.value));
  eventSource.onopen = () => {
    sseStatus.value = "已连接";
  };
  eventSource.onerror = () => {
    sseStatus.value = "连接中断，浏览器会自动重连";
  };
  eventSource.addEventListener("user-sync-status", (event) => {
    const message = event as MessageEvent<string>;
    events.value.unshift(message.data);
    events.value = events.value.slice(0, 5);
  });
}

onMounted(() => {
  startEvents();
  loadHistory().catch((error: Error) => {
    events.value.unshift(error.message);
  });
});

onBeforeUnmount(() => {
  socket?.close();
  socketIo?.disconnect();
  eventSource?.close();
});
</script>

<template>
  <main class="page">
    <header class="hero">
      <p class="eyebrow">FASTAPI + VUE LEARNING LAB</p>
      <h1>IM + MKSaas 章节案例</h1>
      <p>试用 REST 历史消息、WebSocket 聊天、SSE 事件和 iframe 商城交接。</p>
    </header>

    <section class="card">
      <div class="section-heading">
        <div>
          <p class="eyebrow">REAL-TIME CHAT</p>
          <h2>WebSocket 聊天室</h2>
        </div>
        <span class="status">{{ connectionStatus }}</span>
      </div>
      <label class="field">
        演示用户
        <input v-model="userId" maxlength="60" />
      </label>
      <div class="actions">
        <button class="secondary" @click="connectChat">连接聊天室</button>
        <button class="secondary" @click="loadHistory">加载历史消息</button>
      </div>
      <div class="message-list">
        <p v-if="messages.length === 0" class="muted">还没有消息。连接后可以发送第一条。</p>
        <article v-for="message in messages" :key="message.id" class="message">
          <strong>{{ message.sender_id }}</strong>
          <span>{{ message.body }}</span>
          <time>{{ new Date(message.created_at).toLocaleTimeString() }}</time>
        </article>
      </div>
      <form class="composer" @submit.prevent="sendMessage">
        <input v-model="draft" placeholder="输入消息，按回车发送" maxlength="4000" />
        <button type="submit">发送</button>
      </form>
      <p class="hint">此示例使用固定 demo 房间。生产服务还需要登录校验和会话成员授权。</p>
    </section>

    <section class="two-columns">
      <article class="card">
        <div class="section-heading">
          <div>
            <p class="eyebrow">SERVER-SENT EVENTS</p>
            <h2>SSE 单向事件</h2>
          </div>
          <span class="status">{{ sseStatus }}</span>
        </div>
        <p class="muted">服务端每 3 秒发送该用户的 MKSaas 同步状态；EventSource 会自动重连。</p>
        <button class="secondary" @click="startEvents">订阅当前用户状态</button>
        <ul class="event-list">
          <li v-for="(event, index) in events" :key="index">{{ event }}</li>
        </ul>
      </article>
      <article class="card mall-card">
        <p class="eyebrow">EXTERNAL MALL</p>
        <h2>MKSaas iframe 模拟</h2>
        <p class="muted">宿主后端调用本地 mock 同步用户，再请求一次性演示票据。</p>
        <button @click="openMall">同步用户并打开商城</button>
      </article>
    </section>

    <section class="card">
      <div class="section-heading">
        <div>
          <p class="eyebrow">SOCKET.IO ALTERNATIVE</p>
          <h2>Socket.IO 对照示例</h2>
        </div>
        <span class="status">{{ socketIoStatus }}</span>
      </div>
      <p class="muted">独立端口 8002，使用 Socket.IO 协议和房间事件；它不能直接连接上面的原生 WebSocket 服务。</p>
      <div class="actions">
        <button class="secondary" @click="connectSocketIo">连接 Socket.IO</button>
        <button @click="sendSocketIoMessage">发送到 Socket.IO 房间</button>
      </div>
      <ul class="event-list">
        <li v-for="(event, index) in socketIoMessages" :key="index">{{ event }}</li>
      </ul>
    </section>

    <section v-if="mallFrame" class="card">
      <div class="section-heading">
        <div>
          <p class="eyebrow">IFRAME PREVIEW</p>
          <h2>本地商城模拟页</h2>
        </div>
        <button class="secondary" @click="mallFrame = ''">关闭</button>
      </div>
      <iframe :src="mallFrame" title="本地 MKSaas 模拟商城" class="mall-frame"></iframe>
      <p class="hint">一次性票据 URL 仅用于理解交接流程，不是 MKSaas 正式 SSO 方案。</p>
    </section>
  </main>
</template>
