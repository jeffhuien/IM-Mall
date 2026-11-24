#!/usr/bin/env bash
# GitHub Actions 自动部署的入口（docs/design/P1-07-部署.md 第 9.6 节）。
#
# 安装在仓库之外（回滚到没有这个文件的旧 tag 时它也不能消失）：
#   install -m 755 infra/prod/deploy-from-ci.sh /usr/local/bin/im-mall-deploy-ci
# 由 /root/.ssh/authorized_keys 中 CI 专用公钥的 forced command 调用：
#   command="/usr/local/bin/im-mall-deploy-ci",restrict ssh-ed25519 AAAA... im-mall-ci-deploy
# CI 的 ssh 命令行里写的内容（tag）出现在 SSH_ORIGINAL_COMMAND 中，这把钥匙只能用来部署某个 tag，
# 不能执行别的命令、开端口转发或分配终端。
set -euo pipefail

tag="${SSH_ORIGINAL_COMMAND:-}"
if ! [[ "$tag" =~ ^v[A-Za-z0-9_.-]{1,127}$ ]]; then
  echo "拒绝：只接受一个 v 开头的 tag 作为参数（收到：${tag:0:80}）。" >&2
  exit 2
fi

# 同一时间只允许一个部署；文件描述符随 exec 传给 deploy.sh，部署结束才释放。
exec 9>/run/im-mall-deploy.lock
if ! flock -n 9; then
  echo "另一个部署正在进行，稍后在 Actions 页面重新运行 deploy。" >&2
  exit 75
fi

exec bash /root/IM-Mall/infra/prod/deploy.sh "$tag"
