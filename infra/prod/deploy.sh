#!/usr/bin/env bash
# 发版：切到 tag、拉取 CI 构建的镜像、备份、迁移、滚动替换 API、更新 Caddy（docs/design/P1-07-部署.md 第 9 节）。
#
#   bash deploy.sh v26.1124.01           部署/回滚到这个 tag（GitHub Actions 已为它构建镜像）
#   bash deploy.sh --build v26.1124.01   CI 不可用时：在服务器上构建这个 tag（占用 CPU/内存，线上会变慢）
#
# 脚本先把仓库切到 tag（detached HEAD），compose、Caddyfile 和脚本本身都与镜像同一版本；回滚时它们一起回滚。
# API 不停机：先起一个新容器，健康后再优雅停掉旧容器；新容器起不来时自动删掉它，旧版本继续服务。
# 迁移在新旧代码同时运行时执行，必须向前兼容（先加后删，见 P1-07 第 9.5 节）。
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

dc() { docker compose --env-file .env -f compose.yaml "$@"; }
# 读取 .env 里某个变量的值（取最后一次出现的，去掉首尾引号）；没有时为空。
env_value() { sed -n "s/^$1=//p" .env | tail -1 | sed -e "s/^[\"']//" -e "s/[\"']\$//"; }
log() { printf '\n==> %s\n' "$*"; }

usage() {
  echo "用法：bash deploy.sh [--build] <tag>" >&2
  echo "最近的 tag：" >&2
  git tag --list 'v*' --sort=-creatordate | head -5 | sed 's/^/  /' >&2
}

# 整个流程放在函数里：bash 会先读完函数再执行，脚本中途 git checkout 改写自身文件也不受影响。
main() {
cd "$(dirname "$SCRIPT")"

if [ ! -f .env ]; then
  echo "缺少 infra/prod/.env，请先复制 .env.example 并填写。" >&2
  exit 1
fi

local build_flag=""
BUILD_LOCAL=false
if [ "${1:-}" = --build ]; then
  BUILD_LOCAL=true
  build_flag=--build
  shift
fi
TAG="${1:-}"

git fetch -q --tags origin
if [ -z "$TAG" ]; then
  usage
  exit 1
fi
if ! [[ "$TAG" =~ ^v[A-Za-z0-9_.-]{1,127}$ ]] || ! git rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null; then
  echo "没有这个 tag：$TAG（需要 v 开头，并已 git push origin <tag>）。" >&2
  usage
  exit 1
fi

# 切到 tag 后重新执行新版本的脚本。
if [ "$(git rev-parse HEAD)" != "$(git rev-parse "$TAG^{commit}")" ]; then
  if ! git diff --quiet HEAD; then
    echo "服务器仓库有未提交的改动，先处理再部署：" >&2
    git status --short >&2
    exit 1
  fi
  log "切换到 $TAG"
  git -c advice.detachedHead=false checkout -q "$TAG"
  exec bash "$SCRIPT" $build_flag "$TAG"
fi

export IMAGE_TAG="$TAG"
if $BUILD_LOCAL; then
  log "本地构建 $TAG"
  dc build api caddy
else
  log "拉取镜像 $TAG"
  if ! dc pull api caddy; then
    echo "拉取失败：确认 GitHub Actions 已为 $TAG 构建完镜像，且服务器已 docker login ghcr.io。" >&2
    exit 1
  fi
fi

# 拉取成功后才把标签写进 .env：之后手工执行的 docker compose 命令（logs、seed、exec）都用这个版本。
if grep -q '^IMAGE_TAG=' .env; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" .env
else
  printf '\nIMAGE_TAG=%s\n' "$TAG" >> .env
fi

# 文件存储（docs/design/P2-01 7.5～7.7 节）：.env 设了 STORAGE_ENDPOINT 就用外部存储（如 Cloudflare R2），
# 否则用 compose 里的 MinIO。MinIO 在 minio profile 里，这里自动加上，.env 不用写。
use_minio=false
if [ -z "$(env_value STORAGE_ENDPOINT)" ]; then
  use_minio=true
  profiles="${COMPOSE_PROFILES:-$(env_value COMPOSE_PROFILES)}"
  case ",$profiles," in
    *,minio,*) ;;
    *) export COMPOSE_PROFILES="${profiles:+$profiles,}minio" ;;
  esac
elif [ -z "$(env_value STORAGE_PUBLIC_URL)" ]; then
  echo ".env 设了 STORAGE_ENDPOINT（外部存储），还要设置 STORAGE_PUBLIC_URL（浏览器访问的存储地址）。" >&2
  exit 1
fi

log "基础服务"
services="mysql redis"
$use_minio && services="$services minio"
# 异步任务（queue profile，docs/design/P3-01）启用时 RabbitMQ 也是基础服务。
# 不用 grep -q：它找到后立即退出，compose 还在写时会收到 SIGPIPE，pipefail 下整条判断变成失败，
# 于是偶尔误判为“没有 worker”而跳过更新（v26.1127.01 发生过）。grep 不带 -q 会读完全部输出。
queue_enabled=false
if dc config --services | grep -x worker >/dev/null; then
  queue_enabled=true
  services="$services rabbitmq"
fi
# shellcheck disable=SC2086 # 服务名列表按空格拆开
dc up -d --wait $services
if $use_minio; then
  dc run --rm minio-init
elif [ -n "$(dc --profile minio ps -q minio)" ]; then
  echo "提示：已改用外部存储，但 MinIO 容器还在运行。确认数据已迁移（app.scripts.migrate_storage）后停掉它：" >&2
  echo "  docker compose --env-file .env -f compose.yaml --profile minio stop minio" >&2
fi

if [ "${SKIP_BACKUP:-}" != 1 ]; then
  log "备份（SKIP_BACKUP=1 跳过）"
  bash backup.sh
fi

log "数据库迁移"
dc run --rm api-migrate

# 商城（mall profile）启用时才处理；镜像在服务器上构建。
if dc config --services | grep -x mksaas >/dev/null; then
  log "商城"
  dc build mksaas
  dc up -d --wait mksaas
fi

# 先让运行中的 Caddy 加载这个 tag 的 Caddyfile（例如 API 切换时的重试配置）。
caddy_id=$(dc ps -q caddy)
if [ -n "$caddy_id" ]; then
  log "Caddy 热重载配置"
  # 新 Caddyfile 用到了运行中的容器还没有的环境变量（compose 里新加的）时会加载失败；不中止部署，
  # 旧配置继续生效，最后一步重建 Caddy 容器时带上新环境变量再加载（约 1～2 秒不可用）。
  if ! dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile; then
    echo "警告：热重载失败，沿用旧配置；稍后重建 Caddy 容器时加载新配置。" >&2
  fi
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

# worker 不做滚动替换：停旧起新，旧进程处理完进行中的消息（20 秒内）再退出；没处理完的由 broker 重投，
# 至少一次投递 + 幂等消费保证不丢、不重复生效（P3-01 第 10 节）。
if $queue_enabled; then
  log "worker"
  dc up -d --no-deps --wait worker
fi

log "Caddy"
# 镜像或 compose 里的 caddy 配置没变时这一步什么都不做（上面已热重载 Caddyfile）；
# 变了（例如前端有更新）才重建容器，约 1～2 秒不可用，WebSocket 会断开后自动重连。
dc up -d --no-deps caddy

dc ps
echo
echo "已部署 $TAG"
}

main "$@"
