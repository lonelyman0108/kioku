#!/usr/bin/env bash
# 同步 Docker Hub 仓库的简短描述（short description）与完整说明（README / full_description）。
# 用法：dockerhub-description.sh [--dry-run] <owner/repo> <readme-file>
#   --dry-run  只校验描述长度与 README 体积，不调用 Docker Hub API，不要求凭据
# 环境变量：
#   DESCRIPTION         仓库简短描述（必需，不超过 100 字符）
#   DOCKERHUB_USERNAME  Docker Hub 用户名（非 --dry-run 时必需）
#   DOCKERHUB_TOKEN     Docker Hub 访问令牌（Read & Write，非 --dry-run 时必需）
set -euo pipefail

dry=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      dry=1
      shift
      ;;
    -h|--help)
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
      exit 0
      ;;
    -*)
      echo "未知参数：$1" >&2
      exit 2
      ;;
    *)
      break
      ;;
  esac
done

repo=${1:?用法：dockerhub-description.sh [--dry-run] <owner/repo> <readme-file>}
readme=${2:?用法：dockerhub-description.sh [--dry-run] <owner/repo> <readme-file>}
description=${DESCRIPTION:?缺少 DESCRIPTION}

[[ $repo =~ ^[a-z0-9._-]+/[a-z0-9._-]+$ ]] || {
  echo "仓库名格式不正确（需为 owner/repo）：$repo" >&2
  exit 2
}
[ -f "$readme" ] || {
  echo "找不到 README 文件：$readme" >&2
  exit 1
}

desc_len=${#description}
if [ "$desc_len" -gt 100 ]; then
  echo "Docker Hub 简短描述不能超过 100 字符（当前 ${desc_len}）：$description" >&2
  exit 1
fi

readme_bytes=$(wc -c < "$readme" | tr -d '[:space:]')
if [ "$readme_bytes" -gt 25000 ]; then
  echo "Docker Hub README 不能超过 25000 字节（当前 ${readme_bytes}）：$readme" >&2
  exit 1
fi

if [ "$dry" -eq 1 ]; then
  printf '仓库：%s\n简短描述（%s/100 字符）：%s\nREADME：%s（%s/25000 字节）\n' \
    "$repo" "$desc_len" "$description" "$readme" "$readme_bytes"
  exit 0
fi

for tool in curl jq; do
  command -v "$tool" >/dev/null 2>&1 || { echo "缺少 $tool" >&2; exit 2; }
done

username=${DOCKERHUB_USERNAME:?缺少 DOCKERHUB_USERNAME}
token_secret=${DOCKERHUB_TOKEN:?缺少 DOCKERHUB_TOKEN}

login_resp=$(mktemp)
patch_resp=$(mktemp)
trap 'rm -f "$login_resp" "$patch_resp"' EXIT

login_payload=$(jq -n --arg u "$username" --arg p "$token_secret" '{username: $u, password: $p}')
login_code=$(
  curl -sS -o "$login_resp" -w '%{http_code}' \
    -X POST "https://hub.docker.com/v2/users/login/" \
    -H "Content-Type: application/json" \
    -d "$login_payload"
)
if [ "$login_code" != "200" ]; then
  echo "Docker Hub 登录失败（HTTP ${login_code}）" >&2
  exit 1
fi

jwt=$(jq -r '.token // empty' "$login_resp")
if [ -z "$jwt" ]; then
  echo "Docker Hub 登录响应缺少 token" >&2
  exit 1
fi

patch_payload=$(jq -n --arg desc "$description" --rawfile full "$readme" '{description: $desc, full_description: $full}')
patch_code=$(
  curl -sS -o "$patch_resp" -w '%{http_code}' \
    -X PATCH "https://hub.docker.com/v2/repositories/${repo}/" \
    -H "Authorization: JWT ${jwt}" \
    -H "Content-Type: application/json" \
    -d "$patch_payload"
)
if [ "$patch_code" != "200" ]; then
  echo "更新 Docker Hub 仓库 ${repo} 描述失败（HTTP ${patch_code}）：$(jq -r '.message // .detail // "unknown error"' "$patch_resp" 2>/dev/null || true)" >&2
  exit 1
fi

echo "已同步 Docker Hub 描述：${repo}"
