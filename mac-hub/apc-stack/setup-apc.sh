#!/usr/bin/env bash
set -euo pipefail

# ===========================================================================
# Mac mini 24×7 后台无头自动抓宠/刷闪容器：AzurPromiliaCopilot (APC)
# ---------------------------------------------------------------------------
# • 官方多架构镜像 ghcr.io/x-zero-l/azurpromiliacopilot（原生支持 Apple Silicon ARM64）
# • 内置无头 Chromium（网页云游戏）与 ADB，全程后台运行不抢任何键鼠焦点
# • 服务器兼容说明：
#   - 国服官服 / B服：网页云游戏 & 安卓 ADB 完整支持（开箱即用，零模拟器）
#   - 日服（JP）：实验性支持，需走安卓模拟器/手机 ADB（1280×720 横屏；部分无自动战斗的調査关暂不支持）
#   - 欧美/全球国际服（Global）：APC 官方标注「待国际服上线后再适配」
# ===========================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$HOME/apc-stack"

mkdir -p "$STACK_DIR/config" "$STACK_DIR/log"

echo "=== [APC 1/2] 检查容器运行时（OrbStack / Docker） ==="
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "⚠️ 请先启动 OrbStack / Docker 后再执行：bash $SCRIPT_DIR/setup-apc.sh"
  exit 0
fi

echo "=== [APC 2/2] 拉取并启动 AzurPromiliaCopilot ARM64 容器（端口 22467） ==="
docker compose -f "$SCRIPT_DIR/docker-compose.yml" pull
docker compose -f "$SCRIPT_DIR/docker-compose.yml" up -d

echo ""
echo "🎉 AzurPromiliaCopilot 后台抓宠容器已部署就绪！"
echo "   • WebUI 控制台：http://127.0.0.1:22467（局域网/Tailscale 可用手机浏览器直连）"
echo "   • 查看首次随机密码：docker logs azur-promilia-copilot 2>&1 | grep -iE 'password|密码' | tail -n 5"
echo "   • 配置与日志持久化目录：$STACK_DIR/{config,log}"
echo "   • 国服/B服：WebUI 左侧点「云游戏 → 切换为云游戏（网页端）」扫码登录即可全后台挂机刷闪"
echo "   • 日服（实验支持）：连局域网安卓模拟器/手机 ADB（1280×720 横屏），设好 ADB_CONNECT 后重跑即可"
echo "   • 日后更新镜像：docker compose -f $SCRIPT_DIR/docker-compose.yml pull && docker compose -f $SCRIPT_DIR/docker-compose.yml up -d"
