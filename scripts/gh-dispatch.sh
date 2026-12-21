#!/usr/bin/env bash
# gh-dispatch.sh —— 用 GitHub dispatch API 触发本仓库的 workflow。
#
# 单一来源在本仓库 scripts/gh-dispatch.sh；服务器 /usr/local/bin/gh-dispatch.sh
# 是它的部署副本（仅作 EO 端点不可达时的最后兜底，见 docs/ops/定时触发.md）。
# 2026-12-21 运维面板已下线，crontab 已清空，生产调度只剩 EdgeOne schedules。
#
# 用法：
#   gh-dispatch.sh refresh   # 触发 Daily Data Refresh（唯一 workflow）
#
# 2026-12-18：邮件链路（broadcast.yml）已移除，本脚本只保留 refresh。
#
# 凭据：环境变量 GH_DISPATCH_TOKEN，或文件 /root/.gh_dispatch_token（chmod 600）。
# 退出码：0 = 已 dispatch 且 GitHub 返回 204；1 = GitHub 返回非 204；2 = 用法错误；3 = 缺 token。

set -euo pipefail
TOKEN_FILE="${GH_DISPATCH_TOKEN_FILE:-/root/.gh_dispatch_token}"
TOKEN="${GH_DISPATCH_TOKEN:-$(cat "$TOKEN_FILE" 2>/dev/null || true)}"
REPO="${REPO:-liqt91/qdii_limit}"
API="https://api.github.com/repos/$REPO/actions/workflows"
A_H="Accept: application/vnd.github+json"
C_H="Content-Type: application/json"

if [ -z "$TOKEN" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) error: token missing ($TOKEN_FILE)" >&2
  exit 3
fi

case "${1:-}" in
  refresh)
    wf="refresh.yml"
    # refresh.yml 只声明了 workflow_dispatch，没有任何 inputs
    # → 不能传 slot（传了 GitHub 会 422）。时段由 scrape.mjs 按北京时间自己判。
    body='{"ref":"main"}' ;;
  *)
    echo "usage: $0 refresh" >&2
    exit 2 ;;
esac

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -X POST "$API/$wf/dispatches" \
  -H "Authorization: Bearer $TOKEN" -H "$A_H" -H "$C_H" -d "$body")
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $wf -> HTTP $code"
[ "$code" = "204" ] || exit 1
