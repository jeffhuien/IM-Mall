#!/usr/bin/env bash
# 发版：拉取 CI 构建的镜像、执行迁移、滚动替换 API、更新 Caddy（docs/design/P1-07-部署.md 第 9 节）。
#
#   bash deploy.sh             部署当前提交（git pull 之后用）：镜像标签 sha-<HEAD 的 7 位提交号>
#   bash deploy.sh <提交号>     部署/回滚到指定提交的镜像（7 位以上提交号或 sha-xxxxxxx）
#   bash deploy.sh --build     CI 不可用时：在服务器上构建当前代码（占用 CPU/内存，线上会变慢）
#
# API 不停机：先起一个新容器，健康后再优雅停掉旧容器；新容器起不来时自动删掉它，旧版本继续服务。
# 迁移在新旧代码同时运行时执行，必须向前兼容（先加后删，见 P1-07 第 9.5 节）。
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 infra/prod/.env，请先复制 .env.example 并填写。" >&2
  exit 1
fi

dc() { docker compose --env-file .env -f compose.yaml "$@"; }
log() { printf '\n==> %s\n' "$*"; }

BUILD_LOCAL=false
case "${1:-}" in
  --build) BUILD_LOCAL=true; TAG="local-$(git rev-parse --short=7 HEAD)" ;;
  "") TAG="sha-$(git rev-parse --short=7 HEAD)" ;;
  sha-*) TAG="$1" ;;
  *) TAG="sha-$(git rev-parse --short=7 "$1")" ;;
esac
export IMAGE_TAG="$TAG"

# 把标签写进 .env：之后手工执行的 docker compose 命令（logs、seed、exec）都用同一个版本。
if grep -q '^IMAGE_TAG=' .env; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" .env
else
  printf '\nIMAGE_TAG=%s\n' "$TAG" >> .env
fi

if $BUILD_LOCAL; then
  log "本地构建 $TAG"
  dc build api caddy
else
  log "拉取镜像 $TAG"
  if ! dc pull api caddy; then
    echo "拉取失败：确认 GitHub Actions 已为这个提交构建完镜像，且服务器已 docker login ghcr.io。" >&2
    exit 1
  fi
fi

log "基础服务"
dc up -d --wait mysql redis minio
dc run --rm minio-init

if [ "${SKIP_BACKUP:-}" != 1 ]; then
  log "备份（SKIP_BACKUP=1 跳过）"
  bash backup.sh
fi

log "数据库迁移"
dc run --rm api-migrate

# 商城（mall profile）启用时才处理；镜像在服务器上构建。
if dc config --services | grep -qx mksaas; then
  log "商城"
  dc build mksaas
  dc up -d --wait mksaas
fi

# 先让运行中的 Caddy 加载新的 Caddyfile（git pull 带来的改动，例如 API 切换时的重试配置）。
caddy_id=$(dc ps -q caddy)
if [ -n "$caddy_id" ]; then
  log "Caddy 热重载配置"
  dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile
fi

log "滚动替换 API"
old_ids=$(dc ps -q api)
if [ -z "$old_ids" ]; then
  dc up -d --no-deps --wait api
else
  count=$(echo "$old_ids" | wc -l)
  dc up -d --no-deps --no-recreate --scale api=$((count + 1)) api
  new_id=$(dc ps -q api | grep -vxF "$old_ids" | head -1)
  if [ -z "$new_id" ]; then
    echo "没有创建出新的 api 容器。" >&2
    exit 1
  fi

  echo "等待新容器 ${new_id:0:12} 健康……"
  status=starting
  for _ in $(seq 1 60); do
    status=$(docker inspect -f '{{.State.Health.Status}}' "$new_id" 2>/dev/null || echo missing)
    [ "$status" = healthy ] && break
    [ "$status" = unhealthy ] || [ "$status" = missing ] && break
    sleep 2
  done
  if [ "$status" != healthy ]; then
    echo "新 api 容器未能就绪（$status），删除它，旧版本继续服务。日志：" >&2
    docker logs --tail=50 "$new_id" >&2 || true
    docker rm -f "$new_id" >/dev/null
    exit 1
  fi

  # Caddy 每秒刷新一次 api 的 DNS，留出时间让它先认识新实例。
  sleep 3
  echo "优雅停止旧容器……"
  for id in $old_ids; do
    docker stop -t 30 "$id" >/dev/null
    docker rm "$id" >/dev/null
  done
fi

log "Caddy"
running=$(docker inspect -f '{{.Image}}' "$caddy_id" 2>/dev/null || true)
wanted=$(docker image inspect -f '{{.Id}}' "$(dc config --images | grep '/im-mall-caddy:' | head -1)" 2>/dev/null || true)
if [ -n "$running" ] && [ "$running" = "$wanted" ]; then
  echo "Caddy 镜像没有变化，上面已热重载配置。"
else
  # 镜像变了（前端有更新）：重建容器，约 1～2 秒不可用，WebSocket 会断开后自动重连。
  dc up -d --no-deps caddy
fi

dc ps
echo
echo "已部署 $TAG"
