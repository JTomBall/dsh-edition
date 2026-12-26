#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# 大肥鱼 Mac mini 24×7 永续无头中枢 · 一键安装与 launchd 守护脚本
# 用法：
#   git clone -b asus-local https://github.com/JTomBall/dsh-edition.git ~/fishpet-hub
#   bash ~/fishpet-hub/mac-hub/setup-macmini.sh
# =============================================================================

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HUB_ENTRY="$REPO_DIR/mac-hub/hub.js"
DATA_DIR="${FISHPET_HUB_DATA_DIR:-$HOME/fishpet-hub-data}"
PLIST_PATH="$HOME/Library/LaunchAgents/com.fishpet.hub.plist"

echo "=== 1. 检查 Node.js 环境 ==="
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for cand in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$cand" ]]; then NODE_BIN="$cand"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "❌ 未检测到 Node.js，请先在 Mac mini 运行：brew install node"
  exit 1
fi
echo "✅ Node.js: $NODE_BIN ($("$NODE_BIN" -v))"

echo "=== 2. 准备数据目录：$DATA_DIR ==="
mkdir -p "$DATA_DIR/user-accounts" "$DATA_DIR/backups"

if [[ ! -f "$DATA_DIR/hub-config.json" ]]; then
  API_TOKEN="$("$NODE_BIN" -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
  cat > "$DATA_DIR/hub-config.json" <<EOF
{
  "petName": "大肥鱼",
  "mapProvider": "google",
  "httpBind": "0.0.0.0",
  "httpPort": 18790,
  "apiToken": "$API_TOKEN",
  "subnetBroadcast": "192.168.1.255",
  "wolTargets": [
    {
      "name": "asus",
      "label": "主力 ASUS 台式机",
      "mac": "BC-FC-E7-1A-CF-F0",
      "ip": "192.168.1.7"
    }
  ],
  "homeAssistant": {
    "url": "http://127.0.0.1:8123",
    "token": ""
  },
  "dailyBriefCronHm": "08:00"
}
EOF
  echo "✅ 已生成初始配置：$DATA_DIR/hub-config.json"
  echo "🔑 你的私有快捷指令 API Token（请妥善保存，用于 iPhone 剪贴板/Siri 快捷指令）："
  echo "   $API_TOKEN"
else
  echo "ℹ️ 保留现有配置：$DATA_DIR/hub-config.json"
fi

echo "=== 3. 配置 Mac mini 永不休眠 + 来电自动开机（需管理员密码，可跳过） ==="
if sudo -n true 2>/dev/null || read -r -p "是否立即配置 pmset 永不休眠与来电自启？[Y/n] " ans && [[ "${ans:-Y}" =~ ^[Yy]$ ]]; then
  sudo pmset -a sleep 0 displaysleep 10 disksleep 0 autorestart 1 womp 1
  echo "✅ pmset 永续电源策略已生效"
fi

echo "=== 4. 写入并启动 macOS launchd 守护进程 ==="
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fishpet.hub</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$HUB_ENTRY</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$REPO_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>FISHPET_HUB_DATA_DIR</key>
    <string>$DATA_DIR</string>
    <key>PATH</key>
    <string>$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$DATA_DIR/launchd-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$DATA_DIR/launchd-stderr.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
launchctl kickstart -k "gui/$(id -u)/com.fishpet.hub"

sleep 2
echo "=== 5. 检查 Antigravity CLI（/agy 首席参谋） ==="
if [[ -x "$HOME/.local/bin/agy" ]] || command -v agy >/dev/null 2>&1; then
  echo "✅ 已检测到 Antigravity CLI：$(command -v agy || echo "$HOME/.local/bin/agy")"
else
  echo "ℹ️ 尚未安装 Antigravity CLI，可在 Mac mini 运行以下两行让反重力常驻："
  echo "   curl -fsSL https://antigravity.google/cli/install.sh | bash"
  echo "   ~/.local/bin/agy login"
fi

echo "=== 6. 状态自检 ==="
curl -fsS http://127.0.0.1:18790/api/health && echo ""
echo "🎉 大肥鱼 Mac mini 永续中枢已启动！"
echo "   • 日志查看：tail -f $DATA_DIR/hub.log"
echo "   • 把 Windows 迁移包里的配置放到 $DATA_DIR 后执行：launchctl kickstart -k gui/$(id -u)/com.fishpet.hub"
echo "   • 401 室 HA 自动化蓝图（含 6 路 Tapo P110M / 动态算载 /hair / 4 态智能照明状态机 / Abitelax 幂等脚本）："
echo "     $REPO_DIR/mac-hub/ha-blueprints.yaml"

echo ""
echo "=== 7. 部署 M4 日语课堂实时副驾驶（Lecture Copilot） ==="
LECTURE_SETUP="$REPO_DIR/mac-hub/lecture-copilot/setup-lecture-copilot.sh"
if [[ -f "$LECTURE_SETUP" && "${SKIP_LECTURE_COPILOT:-0}" != "1" ]]; then
  if [[ "${INSTALL_LECTURE_COPILOT:-}" == "1" ]] || [[ ! -t 0 ]]; then
    bash "$LECTURE_SETUP"
  else
    read -r -p "是否紧接着部署 M4 日语课堂实时副驾驶（mlx-whisper + iPad 真后台录音工程）？[Y/n] " lc_ans
    if [[ "${lc_ans:-Y}" =~ ^[Yy]$ ]]; then
      bash "$LECTURE_SETUP"
    else
      echo "ℹ️ 已跳过课堂副驾驶，之后可随时运行：bash $LECTURE_SETUP"
    fi
  fi
fi

echo ""
echo "=== 8. 部署 24小时永续 NapCatQQ + DSH QQ 独立桥接 ==="
QQ_SETUP="$REPO_DIR/qq-bridge/setup-mac-napcat.sh"
if [[ -f "$QQ_SETUP" && "${SKIP_QQ_BRIDGE:-0}" != "1" ]]; then
  if [[ "${INSTALL_QQ_BRIDGE:-}" == "1" ]] || [[ ! -t 0 ]]; then
    bash "$QQ_SETUP"
  else
    read -r -p "是否紧接着部署 24小时永续 NapCatQQ（OrbStack ARM64 + qq-bridge launchd）？[Y/n] " qq_ans
    if [[ "${qq_ans:-Y}" =~ ^[Yy]$ ]]; then
      bash "$QQ_SETUP"
    else
      echo "ℹ️ 已跳过 QQ 独立桥接，之后可随时运行：bash $QQ_SETUP"
    fi
  fi
fi

echo ""
echo "=== 9. 部署方案 1+2 家庭串流媒体库（Jellyfin + OpenList WebDAV + 绿联盘分时防休眠） ==="
MEDIA_SETUP="$REPO_DIR/mac-hub/media-stack/setup-media-stack.sh"
if [[ -f "$MEDIA_SETUP" && "${SKIP_MEDIA_STACK:-0}" != "1" ]]; then
  if [[ "${INSTALL_MEDIA_STACK:-}" == "1" ]] || [[ ! -t 0 ]]; then
    bash "$MEDIA_SETUP"
  else
    read -r -p "是否紧接着部署家庭串流媒体库（Jellyfin 8096 + OpenList 5244 + 硬盘盒防休眠）？[Y/n] " md_ans
    if [[ "${md_ans:-Y}" =~ ^[Yy]$ ]]; then
      bash "$MEDIA_SETUP"
    else
      echo "ℹ️ 已跳过媒体库，之后可随时运行：bash $MEDIA_SETUP"
    fi
  fi
fi

echo ""
echo "=== 10. 部署 24×7 后台抓宠/刷闪容器（AzurPromiliaCopilot ARM64 :22467，不抢鼠标） ==="
APC_SETUP="$REPO_DIR/mac-hub/apc-stack/setup-apc.sh"
if [[ -f "$APC_SETUP" && "${SKIP_APC_STACK:-0}" != "1" ]]; then
  if [[ "${INSTALL_APC_STACK:-}" == "1" ]] || [[ ! -t 0 ]]; then
    bash "$APC_SETUP"
  else
    read -r -p "是否紧接着部署蓝色星原后台抓宠容器（AzurPromiliaCopilot ARM64 :22467，零抢鼠标）？[Y/n] " apc_ans
    if [[ "${apc_ans:-Y}" =~ ^[Yy]$ ]]; then
      bash "$APC_SETUP"
    else
      echo "ℹ️ 已跳过 APC 后台抓宠容器，之后可随时运行：bash $APC_SETUP"
    fi
  fi
fi
