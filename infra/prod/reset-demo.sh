#!/usr/bin/env bash
# 定时恢复演示数据（docs/design/P1-07-部署.md 第 6 节）：运行 app.scripts.reset_demo_data，
# 删除四个演示账号参与的全部会话等数据并写入预置对话。由 root 的 crontab 每天调用一次：
#   0 20 * * * /root/IM-Mall/infra/prod/reset-demo.sh >> /var/log/im-mall-reset-demo.log 2>&1
# 也可以手动执行。需要镜像版本已包含该脚本。
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 infra/prod/.env。" >&2
  exit 1
fi

# 与 CI 自动部署共用一把锁：部署进行中就等它结束，最多等 10 分钟。
exec 9>/run/im-mall-deploy.lock
if ! flock -w 600 9; then
  echo "$(date -u +%FT%TZ) 部署一直未结束，跳过本次演示数据恢复。" >&2
  exit 75
fi

echo "$(date -u +%FT%TZ) 开始恢复演示数据"
docker compose --env-file .env -f compose.yaml --profile seed run --rm --no-deps -T api-seed \
  python -m app.scripts.reset_demo_data
echo "$(date -u +%FT%TZ) 完成"
