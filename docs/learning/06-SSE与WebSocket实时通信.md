# 06｜SSE、WebSocket 与 Socket.IO

## 先分清三种通信方式

| 技术 | 通信方式 | 本项目中的用途 |
|---|---|---|
| SSE | 服务端持续向浏览器推送；浏览器命令仍通过 HTTP | 通知、同步进度等单向事件 |
| 原生 WebSocket | 浏览器和服务端双向长连接 | IM 私聊、群聊消息与实时事件 |
| Socket.IO | 基于自身协议提供事件、房间、ack、重连等能力 | 学习对比；当前 FastAPI 主线不默认使用 |

WebSocket 是协议，Socket.IO 是包含额外握手与消息语义的实时通信库。Socket.IO client 不能直接连接 FastAPI 的原生 WebSocket endpoint。要用 Socket.IO，服务端也必须实现 Socket.IO 协议（例如 Python 的 python-socketio）。当前练习选 FastAPI 原生 WebSocket + Vue 原生 WebSocket，减少协议层复杂度；学习 Socket.IO 的房间、ack 和重连模型仍有价值。

## FastAPI 原生 WebSocket：最小收发

下面只演示连接和 JSON 消息。实际 IM 还要认证用户、验证 conversation membership、保存消息，并向会话内其他在线连接广播。

~~~python
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

app = FastAPI()

@app.websocket("/ws/im")
async def im_socket(websocket: WebSocket):
    user = await authenticate_websocket(websocket)
    await websocket.accept()
    try:
        while True:
            event = await websocket.receive_json()
            message = await chat_service.save_if_member(user.id, event)
            await websocket.send_json({
                "type": "chat.message",
                "data": message,
            })
    except WebSocketDisconnect:
        await connection_manager.disconnect(user.id, websocket)
~~~

这里的 authenticate_websocket、chat_service 和 connection_manager 是项目服务，不是 FastAPI 内置函数。对端广播要由连接管理器或跨进程的发布/订阅层完成；演示代码只回给当前连接。

## Vue：浏览器原生 WebSocket

~~~ts
const ws = new WebSocket(`${wsBaseUrl}/ws/im`);

ws.addEventListener('open', () => {
  ws.send(JSON.stringify({
    type: 'chat.send',
    data: { conversationId, clientMessageId, content: '你好' },
  }));
});

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.type === 'chat.message') {
    messages.value.push(message.data);
  }
});
~~~

生产代码还要处理 close/error、重连退避、重复连接、心跳和未发送队列。浏览器 WebSocket API 不能随意设置 Authorization header；常见方案是安全 Cookie、同源部署或短期连接凭据，并在服务端验证。不要把长期访问令牌写进 URL 日志。

## SSE：单向通知流

SSE 的响应类型是 text/event-stream。这里用 Starlette/FastAPI 的 StreamingResponse 演示；事件源要处理心跳、取消和下游断开。

~~~python
import json
from fastapi.responses import StreamingResponse

async def event_stream(user_id: str):
    async for event in notification_service.subscribe(user_id):
        yield "data: " + json.dumps(event) + "\n\n"

@app.get("/events")
async def events(current_user=Depends(get_current_user)):
    return StreamingResponse(
        event_stream(current_user.id),
        media_type="text/event-stream",
    )
~~~

浏览器 EventSource 会重连，但原生 EventSource 不便设置自定义 Authorization header；可选择安全 Cookie、同源部署或 fetch streaming。反向代理需关闭响应缓冲并配置合适的超时/心跳。

## IM 可靠性要点

1. 服务端先验证用户和会话成员资格，再接受聊天写入。
2. 消息先持久化，提交成功后才确认/广播；历史数据库是事实来源。
3. 使用 clientMessageId 或等价幂等键避免重试产生重复消息。
4. 断线重连后用 REST cursor 拉取缺失历史；在线事件不是持久化历史。
5. typing、在线状态可丢失；聊天记录不能只存在进程内存。
6. 多实例运行时，进程内连接表无法广播到其他实例；后续用 Redis Pub/Sub、消息代理或专用实时层协作。
7. 限制消息大小、速率和连接数；校验 Origin，使用 HTTPS/WSS，避免记录凭据和正文。

## IM + MKSaas 集成映射

聊天消息使用 WebSocket；会话列表、历史和成员操作使用 HTTP；MKSaas 购物界面由 Vue iframe 承载。商城页面不是聊天 WebSocket 的一部分。若宿主需要展示 MKSaas SSO/用户同步状态，可由 FastAPI 发布 SSE 通知；是否需要商城订单事件取决于 MKSaas 是否提供正式回调/API，现阶段不假设。

iframe 的跨站认证可能受到浏览器第三方 Cookie / 存储策略影响。需在目标浏览器验证 MKSaas 实际登录会话是否可用；优先按 MKSaas 文档采用受支持的 SSO 流程，并评估可控的同站域名部署。参见 [MDN 第三方 Cookie 说明](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies)。

## 练习

1. 让 FastAPI 接受原生 WebSocket JSON event，并在客户端断开时清理连接。
2. 加入会话成员校验与数据库写入，再向当前连接确认 messageId。
3. 比较 SSE、原生 WebSocket 与 Socket.IO；解释每个场景选择它们的原因及协议边界。

## 本章案例

运行 [SSE 与原生 WebSocket 路由](../../examples/backend/app/api/realtime.py) 和 [Vue 客户端](../../examples/vue-client/src/App.vue)；Socket.IO 协议对照见 [socketio_demo.py](../../examples/backend/app/socketio_demo.py)。

## 官方资料

- [FastAPI WebSockets](https://fastapi.tiangolo.com/advanced/websockets/)
- [FastAPI StreamingResponse](https://fastapi.tiangolo.com/advanced/custom-response/)
- [Socket.IO 协议与能力说明](https://socket.io/docs/v4/)
- [python-socketio 文档](https://python-socketio.readthedocs.io/)
- [MDN 第三方 Cookie 与 iframe](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies)
