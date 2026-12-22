#!/usr/bin/env bash
# 用 Cloudflare R2 在 job 之间中转安装包，代替 actions/upload-artifact（README“安装包中转（R2）”）。
# 由 desktop-release.yml、mobile-release.yml 调用，三个系统的 runner 都自带 AWS CLI。
#   r2.sh check                   检查凭证和存储桶，在耗时的构建之前执行
#   r2.sh upload <前缀> <文件>...   上传到 <前缀>/<文件名>
#   r2.sh download <前缀> <目录>    把 <前缀>/<第几次运行>/ 下的安装包合并下载到目录
# 不删除 R2 上的文件，清理由存储桶的过期规则负责。
# 环境变量：R2_ENDPOINT（https://<账户 ID>.r2.cloudflarestorage.com）、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY、R2_BUCKET。
set -euo pipefail

for name in R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
  if [ -z "${!name:-}" ]; then
    echo "::error::缺少 ${name}，secrets 配在 GitHub 的 environment DEPLOY 里，见 README 的安装包中转（R2）" >&2
    exit 1
  fi
done

export AWS_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY AWS_DEFAULT_REGION=auto
# 新版 AWS CLI 默认附加的校验和 R2 不完全支持，只在接口要求时才发送。
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required

r2() { aws --endpoint-url "$R2_ENDPOINT" "$@"; }

check() {
  r2 s3api list-objects-v2 --bucket "$R2_BUCKET" --max-keys 1 >/dev/null
  echo "R2 存储桶 $R2_BUCKET 可以访问"
}

upload() {
  local prefix=$1 file
  shift
  # 先确认文件都在，避免只传一部分。
  for file in "$@"; do
    [ -f "$file" ] || { echo "::error::没有找到安装包 $file" >&2; exit 1; }
  done
  for file in "$@"; do
    r2 s3 cp "$file" "s3://$R2_BUCKET/$prefix/$(basename "$file")" --no-progress
  done
}

# 重跑时每次运行（run attempt）各有一个子目录，因为存储桶的锁定规则不允许覆盖。
# 只重跑失败的 job 时，安装包分散在几个子目录里，按次序合并，同名文件以后一次为准。
download() {
  local parts dir
  parts=$(mktemp -d)
  r2 s3 cp "s3://$R2_BUCKET/$1/" "$parts" --recursive --no-progress
  mkdir -p "$2"
  for dir in $(ls "$parts" | sort -n); do cp "$parts/$dir"/* "$2/"; done
  rm -rf "$parts"
  # 前缀下没有文件时 aws 也返回成功，这里要报错。
  [ -n "$(ls -A "$2")" ] || { echo "::error::R2 的 $1/ 下没有文件" >&2; exit 1; }
}

command=${1:-}
case $command:$# in
  check:1 | upload:[3-9] | download:3) shift; "$command" "$@" ;;
  *) echo "用法：$0 check | upload <前缀> <文件>... | download <前缀> <目录>" >&2; exit 2 ;;
esac
