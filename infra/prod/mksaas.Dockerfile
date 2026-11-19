# syntax=docker/dockerfile:1
# MKSaas 生产镜像（docs/design/P1-07-部署.md）。构建上下文是仓库根目录。
# 保留 dev 依赖，因为 one-shot 迁移服务要运行 drizzle-kit。
FROM node:24-alpine

RUN apk add --no-cache libc6-compat \
    && npm install -g pnpm@12.8.1

WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/api-client ./packages/api-client
COPY apps/mksaas ./apps/mksaas
COPY apps/web/package.json ./apps/web/package.json
COPY examples/vue-client/package.json ./examples/vue-client/package.json

RUN pnpm install --frozen-lockfile --filter @im-mall/mksaas...

# NEXT_PUBLIC_* 在 next build 时内联；运行时由 compose 再提供一次。
ARG NEXT_PUBLIC_BASE_URL
ARG NEXT_PUBLIC_DEMO_WEBSITE=false
ENV NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL \
    NEXT_PUBLIC_DEMO_WEBSITE=$NEXT_PUBLIC_DEMO_WEBSITE

# 仅用于让 next build 期间的模块能完成配置校验；运行时由 compose 覆盖。
ENV DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build \
    BETTER_AUTH_SECRET=build-time-placeholder-at-least-32-characters

# next build 的类型检查阶段比较吃内存；受限环境默认堆只有 ~800MB，会 OOM。
# 如果服务器只有 2GB 内存，先加 swap，或把 1536 调到机器能承受的值。
ENV NODE_OPTIONS=--max-old-space-size=1536 \
    NEXT_TELEMETRY_DISABLED=1

RUN pnpm --filter @im-mall/mksaas build

ENV NODE_ENV=production

EXPOSE 3000
CMD ["pnpm", "--filter", "@im-mall/mksaas", "exec", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
