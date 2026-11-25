#!/bin/sh
# MinIO 初始化（docs/design/P2-01-文件存储与头像.md 第 2、7.2 节）。幂等，本地与生产共用，可重复执行。
# 由一次性容器 minio-init 运行（复用 MinIO 镜像自带的 mc）；也可以在装了 mc 的机器上手动执行。
#
# 必需环境变量：
#   MINIO_URL                      MinIO S3 API 地址，如 http://minio:9000
#   MINIO_ROOT_USER / MINIO_ROOT_PASSWORD   root 账号，只用于初始化
#   STORAGE_BUCKET                 存储桶，如 im-mall-files
#   STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY API 专用账号（只授权下面的存储桶）
# 可选：
#   STORAGE_EXTRA_BUCKETS          空格分隔的其他存储桶，按同样规则初始化并授权给专用账号；
#                                  本地填测试桶 im-mall-files-test，生产不填。
set -eu

: "${MINIO_URL:?}" "${MINIO_ROOT_USER:?}" "${MINIO_ROOT_PASSWORD:?}"
: "${STORAGE_BUCKET:?}" "${STORAGE_ACCESS_KEY:?}" "${STORAGE_SECRET_KEY:?}"
BUCKETS="$STORAGE_BUCKET ${STORAGE_EXTRA_BUCKETS:-}"
POLICY_NAME=im-mall-files
WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

# mc 的配置写到临时目录，不在容器或本机留下 root 凭据。
export MC_CONFIG_DIR="$WORK_DIR/mc"
mc alias set im "$MINIO_URL" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

# 未被引用的上传留在 tmp/，1 天后自动删除。import 会整体替换生命周期配置，重复执行结果不变。
cat >"$WORK_DIR/lifecycle.json" <<'JSON'
{
  "Rules": [
    {
      "ID": "expire-tmp-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "tmp/" },
      "Expiration": { "Days": 1 }
    }
  ]
}
JSON

resources=""
for bucket in $BUCKETS; do
  mc mb --ignore-existing "im/$bucket"
  # 存储桶完全私有：头像也经 API 跳转到预签名地址（docs/design/P2-01 1.1 版）。撤销旧版开放的匿名读。
  mc anonymous set none "im/$bucket/avatars/" >/dev/null
  mc ilm import "im/$bucket" <"$WORK_DIR/lifecycle.json" >/dev/null
  resources="$resources\"arn:aws:s3:::$bucket\", \"arn:aws:s3:::$bucket/*\", "
  echo "bucket ready: $bucket"
done
resources=${resources%, }

# API 专用账号的权限：只能读写删上面的存储桶里的对象、查看存储桶，不能改策略、建桶或管理用户。
cat >"$WORK_DIR/policy.json" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetBucketLocation",
        "s3:ListBucket",
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject"
      ],
      "Resource": [$resources]
    }
  ]
}
JSON

# create 对已存在的策略会用新内容覆盖；user add 对已存在的用户会更新密码。
mc admin policy create im "$POLICY_NAME" "$WORK_DIR/policy.json" >/dev/null
mc admin user add im "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY" >/dev/null
# 已经绑定过时 attach 报 “already in effect”，视为成功。MinIO 镜像很精简（可能没有 grep），只用 shell 内建命令判断。
if ! out=$(mc admin policy attach im "$POLICY_NAME" --user "$STORAGE_ACCESS_KEY" 2>&1); then
  case "$out" in
    *already*) ;;
    *) echo "$out" >&2; exit 1 ;;
  esac
fi
echo "user ready: $STORAGE_ACCESS_KEY (policy $POLICY_NAME)"
