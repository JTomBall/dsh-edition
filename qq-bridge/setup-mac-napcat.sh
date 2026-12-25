#!/usr/bin/env bash
set -euo pipefail

# ===========================================================================
# M4 Mac mini 24小时永续：NapCatQQ (OrbStack/Docker ARM64) + DSH QQ 独立桥接一键部署
# ===========================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$HOME/napcat-data"
CONFIG_FILE="$SCRIPT_DIR/config.json"
LOG_DIR="$SCRIPT_DIR/logs"
PLIST_PATH="$HOME/Library/LaunchAgents/com.fishpet.qq-bridge.plist"

mkdir -p "$DATA_DIR/config" "$DATA_DIR/qq" "$LOG_DIR" "$SCRIPT_DIR/inbox"

echo "=== [QQ-Bridge 1/4] 检查容器运行时（推荐 OrbStack） ==="
if ! command -v docker >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "📦 正在通过 Homebrew 安装 OrbStack（比 Docker Desktop 更轻省内存）..."
    brew install --cask orbstack || true
    open -a OrbStack || true
    echo "⏳ 等待 OrbStack 初始化（最多 45 秒）..."
    for _ in $(seq 1 15); do
      if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        break
      fi
      sleep 3
    done
  fi
fi

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "⚠️ 容器引擎尚未就绪（OrbStack 首次打开需在桌面点一次同意启动）。"
  echo "   启动 OrbStack 后重新执行：bash $SCRIPT_DIR/setup-mac-napcat.sh"
  exit 0
fi

echo "=== [QQ-Bridge 2/4] 启动 NapCatQQ ARM64 永续容器（仅绑定 127.0.0.1 本机） ==="
docker pull mlikiowa/napcat-docker:latest
docker rm -f napcat >/dev/null 2>&1 || true

NAPCAT_ACCOUNT="${QQ_BOT_ACCOUNT:-}"
ACCOUNT_ENV=()
if [[ -n "$NAPCAT_ACCOUNT" ]]; then
  ACCOUNT_ENV=(-e "ACCOUNT=$NAPCAT_ACCOUNT")
fi

# 严格仅绑定 127.0.0.1，防止端口暴露到局域网/公网；走宿主机直连网络（勿走代理）
docker run -d \
  --name napcat \
  --restart unless-stopped \
  -e TZ=Asia/Tokyo \
  "${ACCOUNT_ENV[@]}" \
  -p 127.0.0.1:3000:3000 \
  -p 127.0.0.1:3001:3001 \
  -p 127.0.0.1:6099:6099 \
  -v "$DATA_DIR/config:/app/napcat/config" \
  -v "$DATA_DIR/qq:/app/.config/QQ" \
  mlikiowa/napcat-docker:latest

echo "✅ NapCatQQ 容器已启动（开机自启 + 崩了自动拉起）"

echo "=== [QQ-Bridge 3/4] 初始化 qq-bridge/config.json ==="
NODE_BIN="$(command -v node || echo "/opt/homebrew/bin/node")"
if [[ ! -f "$CONFIG_FILE" ]]; then
  RAND_TOKEN="$("$NODE_BIN" -e "console.log(require('crypto').randomBytes(16).toString('hex'))")"
  cat > "$CONFIG_FILE" <<EOF
{
  "napcat": {
    "wsUrl": "ws://127.0.0.1:3001",
    "httpUrl": "http://127.0.0.1:3000",
    "token": "$RAND_TOKEN",
    "offlineAlertMs": 60000
  },
  "dsh": {
    "defaultOwnerMode": "work",
    "endpoint": "",
    "token": "",
    "timeoutMs": 180000,
    "fallbackToApiWhenOffline": true
  },
  "deepseekApi": {
    "apiKey": "",
    "model": "deepseek-chat",
    "guestSystemPrompt": "你是一个在 QQ 上友善、机智、简洁的 AI 助手。回答自然口语化、重点清晰。你没有访问宿主机电脑文件的权限。"
  },
  "whitelist": {
    "ownerQQs": [],
    "allowedFriendQQs": [],
    "allowedGroupIds": [],
    "groupRequireAt": true,
    "groupPrefix": "/ask"
  },
  "rateLimit": {
    "minIntervalMs": 2500,
    "maxChunkChars": 1100
  }
}
EOF
  chmod 600 "$CONFIG_FILE"
  echo "✅ 已生成 $CONFIG_FILE（OneBot Token: $RAND_TOKEN）"
else
  echo "ℹ️ 已保留现有 $CONFIG_FILE"
fi

echo "=== [QQ-Bridge 4/4] 安装 macOS launchd 24小时永续守护 ==="
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fishpet.qq-bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$SCRIPT_DIR/bridge.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$SCRIPT_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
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
  <string>$LOG_DIR/launchd-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/launchd-stderr.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
launchctl kickstart -k "gui/$(id -u)/com.fishpet.qq-bridge"

echo ""
echo "🎉 Mac mini 24小时永续 QQ 桥接已部署完成！最后只需 2 分钟配对扫码："
echo "   1. 浏览器打开 NapCat WebUI：http://127.0.0.1:6099/webui（首次登录密码看 docker logs napcat | grep token）"
echo "   2. 用【新 QQ 小号】扫码登录，并在「网络配置」新建 WebSocket 服务器：0.0.0.0:3001，填入下面 Token："
"$NODE_BIN" -e "const c=JSON.parse(require('fs').readFileSync('$CONFIG_FILE','utf8')); console.log('      OneBot Token: ' + (c.napcat && c.napcat.token || ''));"
echo "   3. 在 $CONFIG_FILE 的 whitelist.ownerQQs 填入你的主力 QQ 大号后重启："
echo "      launchctl kickstart -k gui/$(id -u)/com.fishpet.qq-bridge"
echo "   4. 掉线超过 1 分钟会自动通过 Telegram + Bark 通知你回来扫码～"
