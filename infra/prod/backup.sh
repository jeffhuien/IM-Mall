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

docker compose --env-file .env -f compose.yaml exec -T postgres \
  sh -c 'exec env PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U im_mall im_mall' \
  | gzip > "$BACKUP_DIR/postgres-$STAMP.sql.gz"

find "$BACKUP_DIR" -type f -mtime +7 -delete
echo "备份完成：$BACKUP_DIR/mysql-$STAMP.sql.gz、$BACKUP_DIR/postgres-$STAMP.sql.gz"
