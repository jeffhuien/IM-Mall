# 04｜Redis 缓存与限流

## Redis 在后端系统里做什么

Redis 是内存型数据服务，常用于缓存、会话、速率限制、队列/流和短期协调。学习阶段先把关系型数据库作为事实来源；缓存可删除、可过期，不承担唯一的长期业务真相。

## Cache-Aside 读取流程

读取先查 Redis，命中则返回；未命中查数据库，再写入 Redis 并设置 TTL。更新时先写数据库，再删除缓存键。删除通常比同步更新复杂对象安全。

~~~ts
const key = 'profile:' + userId;
const cached = await this.redis.get(key);

if (cached) return JSON.parse(cached);

const profile = await this.prisma.user.findUnique({
  where: { id: userId },
});

if (profile) {
  await this.redis.set(key, JSON.stringify(profile), 'EX', 60);
}
return profile;
~~~

假设已注入 Redis 客户端。node-redis 和 ioredis 设置过期时间的参数形式不同，按所用客户端文档调整。

~~~python
import json

key = f"profile:{user_id}"
cached = await redis.get(key)

if cached is not None:
    return json.loads(cached)

profile = await repository.get_user_profile(user_id)
if profile is not None:
    await redis.set(key, json.dumps(profile), ex=60)

return profile
~~~

Python 例子假设使用 redis.asyncio，且客户端以 decode_responses=True 创建。

## 写入、过期和常见故障

- 数据库写入成功后删除对应缓存键；缓存删除失败时要记录并可重试。
- TTL 控制最多允许数据旧多久，不保证永远准确。
- 热点 key 过期时大量请求可能同时回源，形成 cache stampede；流量大时再学互斥刷新、随机 TTL 或提前刷新。
- 防缓存穿透可短暂缓存“未找到”；避免对用户任意输入的 key 无限写入。
- 不要把敏感 token 放入没有明确访问控制和过期策略的缓存。

## 限流与分布式锁

固定窗口可用 key + INCR + 过期做简化计数。递增和首次设置过期要具备原子性，可用 Lua 脚本或 Redis Function。分布式锁还要考虑过期、续租、持有者 token 和 fencing token；不要用一个 SET NX 例子就认为覆盖所有并发场景。

## 练习

给用户资料或会话列表增加 60 秒缓存；更新资料后删除缓存。制造 Redis 不可用，决定读请求回退宿主数据库还是快速失败，并说明权衡。记录 cache hit/miss。

## IM + 商城映射

Redis TTL 可表达短期在线状态和连接心跳；会话列表等宿主数据可按需要做有 TTL 的缓存。聊天历史仍以宿主 PostgreSQL 为准。当前项目采用原生 WebSocket，Redis 仅在需要跨进程广播/协调时引入，不作为消息记录库。MKSaas 内部数据缓存由其自身负责。

## 本章案例

运行 [会话列表 Cache-Aside 案例](../../examples/backend/app/api/conversations.py)：GET 缓存用户会话列表，新建会话后删除成员缓存键；Redis 故障时读请求回源数据库。命令见 [examples README](../../examples/README.md#第-04-章cache-aside)。

## 官方资料

- [Redis Cache-Aside](https://redis.io/docs/latest/develop/use-cases/cache-aside/) · [Redis 常见场景](https://redis.io/docs/latest/develop/use-cases/)
- [redis-py asyncio](https://redis.readthedocs.io/en/stable/examples/asyncio_examples.html)
- [node-redis](https://redis.io/docs/latest/develop/clients/nodejs/)

