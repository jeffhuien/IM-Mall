#!/usr/bin/env bash
# MySQL 与 PostgreSQL 备份，默认保留 7 天（docs/design/P1-07-部署.md）。
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 infra/prod/.env。" >&2
  exit 1
fi

BACKUP_DIR=${BACKUP_DIR:-./backups}
mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

docker compose --env-file .env -f compose.yaml exec -T mysql \
  sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines im_mall' \
  | gzip > "$BACKUP_DIR/mysql-$STAMP.sql.gz"

DONE="$BACKUP_DIR/mysql-$STAMP.sql.gz"

# 商城在 mall profile 里，可能没有运行（docs/design/P1-07-部署.md 6.3 节）；没运行就跳过 PostgreSQL。
if [ -n "$(docker compose --env-file .env -f compose.yaml ps -q --status running postgres 2>/dev/null)" ]; then
  docker compose --env-file .env -f compose.yaml exec -T postgres \
    sh -c 'exec env PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U im_mall im_mall' \
    | gzip > "$BACKUP_DIR/postgres-$STAMP.sql.gz"
  DONE="$DONE、$BACKUP_DIR/postgres-$STAMP.sql.gz"
else
  echo "postgres 未运行（商城未启用），跳过商城数据库备份。"
fi

find "$BACKUP_DIR" -type f -mtime +7 -delete
echo "备份完成：$DONE"
