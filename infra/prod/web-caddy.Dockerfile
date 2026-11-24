# syntax=docker/dockerfile:1
# 构建 Vue Web，并把产物放进 Caddy 镜像（主站静态文件 + /api 反代）。
# 构建上下文是仓库根目录。

FROM node:24-alpine AS web

RUN apk add --no-cache libc6-compat \
    && npm install -g pnpm@12.8.1

WORKDIR /repo

# workspace 清单：web 构建只依赖 api-client，另外两个包只需要 package.json 让 pnpm 识别 workspace。
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/api-client ./packages/api-client
COPY apps/web ./apps/web
COPY apps/mksaas/package.json ./apps/mksaas/package.json
COPY examples/vue-client/package.json ./examples/vue-client/package.json

RUN pnpm install --frozen-lockfile --filter @im-mall/web...

ARG VITE_MALL_URL
ENV VITE_MALL_URL=$VITE_MALL_URL
RUN pnpm --filter @im-mall/web build

FROM caddy:2-alpine

COPY --from=web /repo/apps/web/dist /srv/web
COPY infra/prod/caddy/Caddyfile /etc/caddy/Caddyfile

EXPOSE 80 443 8080
