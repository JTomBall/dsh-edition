#!/usr/bin/env bash
set -euo pipefail

# ===========================================================================
# Mac mini M6 方案 1+2：本地分层影音库（Jellyfin + 2TB防休眠）+ 云盘串流（OpenList WebDAV）
# ===========================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$HOME/media-stack"
KEEPALIVE_SCRIPT="$STACK_DIR/hdd-keepalive.sh"
KEEPALIVE_PLIST="$HOME/Library/LaunchAgents/com.fishpet.hdd-keepalive.plist"

mkdir -p "$STACK_DIR/jellyfin/config" "$STACK_DIR/jellyfin/cache" "$STACK_DIR/openlist/data" "$STACK_DIR/local-media"

echo "=== [Media 1/3] 检查容器运行时（OrbStack / Docker） ==="
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "⚠️ 请先启动 OrbStack / Docker 后再执行：bash $SCRIPT_DIR/setup-media-stack.sh"
  exit 0
fi

echo "=== [Media 2/3] 启动 Jellyfin (8096) + OpenList (5244) 容器 ==="
docker compose -f "$SCRIPT_DIR/docker-compose.yml" pull
docker compose -f "$SCRIPT_DIR/docker-compose.yml" up -d

echo "=== [Media 3/3] 安装 UGREEN 3.5寸硬盘盒「白天防休眠 / 凌晨自动静音休眠」守护 ==="
cat > "$KEEPALIVE_SCRIPT" <<'EOF'
#!/usr/bin/env bash
# 08:00-01:59 期间每 3 分钟轻触一次外置盘，防止绿联硬盘盒 5 分钟停转导致播放转圈；
# 02:00-07:59 凌晨时段静默放行，让机械硬盘安心停转保持卧室零噪音。
HOUR=$(date +%H)
if (( 10#$HOUR >= 2 && 10#$HOUR < 8 )); then
  exit 0
fi
for vol in "/Volumes/HDD" "/Volumes/Media2TB"; do
  if [[ -d "$vol" ]]; then
    touch "$vol/.fishpet-keepalive" 2>/dev/null || true
  fi
done
EOF
chmod +x "$KEEPALIVE_SCRIPT"

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$KEEPALIVE_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fishpet.hdd-keepalive</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$KEEPALIVE_SCRIPT</string>
  </array>
  <key>StartInterval</key>
  <integer>180</integer>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$KEEPALIVE_PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$KEEPALIVE_PLIST"

echo ""
echo "🎉 方案 1+2 家庭串流媒体库已部署就绪！"
echo "   • Jellyfin 网页端：http://127.0.0.1:8096（媒体库添加 /media/hot 与 /media/volumes/Media2TB）"
echo "   • OpenList 网页端：http://127.0.0.1:5244（首次随机密码查：docker logs openlist | grep -i password）"
echo "   • WebDAV 挂载地址（填进 iPhone/iPad Infuse 或 VidHub）：http://<MacMini局域网或TailscaleIP>:5244/dav"
echo "   • 提示：把现有绿联 2TB 机械盘插 Mac mini 用「磁盘工具」抹成 APFS 并命名为 Media2TB，即可自动挂载并享受白天防休眠+凌晨静音休眠！"
