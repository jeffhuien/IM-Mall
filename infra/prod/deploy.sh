#!/usr/bin/env bash
# 首次部署与日常升级：构建镜像、执行迁移、启动全部服务（docs/design/P1-07-部署.md）。
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 infra/prod/.env，请先复制 .env.example 并填写。" >&2
  exit 1
fi

docker compose --env-file .env -f compose.yaml build
docker compose --env-file .env -f compose.yaml up -d --remove-orphans
docker compose --env-file .env -f compose.yaml ps
