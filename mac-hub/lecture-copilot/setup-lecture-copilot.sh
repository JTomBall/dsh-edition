#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# 大肥鱼 · M4 Mac mini 日语课堂实时副驾驶（Lecture Copilot）一键部署脚本
# 自动挂载在无头大肥鱼（setup-macmini.sh）之后运行，也可单独重跑：
#   bash ~/fishpet-hub/mac-hub/lecture-copilot/setup-lecture-copilot.sh
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_DIR="${FISHPET_HUB_DATA_DIR:-$HOME/fishpet-hub-data}"
LECTURE_DATA_DIR="${LECTURE_COPILOT_DATA_DIR:-$DATA_DIR/lecture-copilot}"
VENV_DIR="$LECTURE_DATA_DIR/venv"
WHISPER_MODEL="${LECTURE_WHISPER_MODEL:-mlx-community/whisper-large-v3-turbo}"
LECTURE_PORT="${LECTURE_HTTP_PORT:-18795}"
PLIST_PATH="$HOME/Library/LaunchAgents/com.fishpet.lecture.plist"

echo ""
echo "============================================================================="
echo "🎓 开始部署 M4 Mac mini 日语课堂实时副驾驶（Lecture Copilot）"
echo "============================================================================="

echo "=== [1/6] 检查 Node.js 与 Homebrew 依赖（python3 / ffmpeg / poppler / xcodegen） ==="
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for cand in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$cand" ]]; then NODE_BIN="$cand"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "❌ 未检测到 Node.js，请先运行：brew install node"
  exit 1
fi

BREW_BIN="$(command -v brew || true)"
if [[ -z "$BREW_BIN" && -x /opt/homebrew/bin/brew ]]; then
  BREW_BIN="/opt/homebrew/bin/brew"
fi

if [[ -n "$BREW_BIN" ]]; then
  for pkg in python ffmpeg poppler xcodegen; do
    if ! "$BREW_BIN" list --formula "$pkg" >/dev/null 2>&1; then
      echo "📦 安装 Homebrew 依赖：$pkg ..."
      "$BREW_BIN" install "$pkg" || echo "⚠️ $pkg 安装出现警告，将继续尝试后续步骤"
    else
      echo "✅ 已安装：$pkg"
    fi
  done
else
  echo "⚠️ 未检测到 Homebrew，请确认系统已安装 python3、ffmpeg、poppler（pdftotext）与 xcodegen"
fi

PYTHON_SYS="$(command -v python3 || true)"
if [[ -x /opt/homebrew/bin/python3 ]]; then
  PYTHON_SYS="/opt/homebrew/bin/python3"
fi
if [[ -z "$PYTHON_SYS" ]]; then
  echo "❌ 未检测到 python3，请先运行：brew install python"
  exit 1
fi
echo "✅ Python: $PYTHON_SYS ($("$PYTHON_SYS" --version))"

echo "=== [2/6] 准备数据目录与隔离 Python 虚拟环境（M4 MLX-Whisper） ==="
mkdir -p "$LECTURE_DATA_DIR/books" "$LECTURE_DATA_DIR/sessions"

if [[ ! -d "$VENV_DIR" ]]; then
  "$PYTHON_SYS" -m venv "$VENV_DIR"
fi
VENV_PY="$VENV_DIR/bin/python3"
VENV_PIP="$VENV_DIR/bin/pip"

"$VENV_PIP" install --upgrade pip >/dev/null 2>&1 || true
ARCH="$(uname -m)"
if [[ "$ARCH" == "arm64" && "$(uname -s)" == "Darwin" ]]; then
  echo "🚀 检测到 Apple Silicon ($ARCH)，安装 M4 GPU 加速版 mlx-whisper 与 pypdf ..."
  "$VENV_PIP" install --upgrade mlx-whisper pypdf
else
  echo "ℹ️ 非 Apple Silicon macOS ($ARCH)，仅安装 pypdf（可在 config.json 切换云端 ASR）"
  "$VENV_PIP" install --upgrade pypdf
fi

echo "=== [3/6] 预热下载日语高精度 MLX Whisper 模型（首次约 1.5GB，已缓存则秒过） ==="
if [[ "$ARCH" == "arm64" && "$(uname -s)" == "Darwin" ]]; then
  if [[ "${SKIP_MODEL_PRELOAD:-0}" != "1" ]]; then
    "$VENV_PY" -c "
import os, subprocess, tempfile, mlx_whisper
repo = os.environ.get('WHISPER_MODEL', '$WHISPER_MODEL')
print('⬇️ 校验/拉取模型：', repo)
with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tf:
    p = tf.name
try:
    subprocess.run(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '0.5', p], capture_output=True, check=False)
    mlx_whisper.transcribe(p, path_or_hf_repo=repo, language='ja', condition_on_previous_text=False)
    print('✅ MLX Whisper 模型已就绪：', repo)
finally:
    if os.path.exists(p): os.unlink(p)
" || echo "⚠️ 模型预热暂未完成（服务启动后仍会自动重试拉取）"
  fi
fi

echo "=== [4/6] 自动生成 iPadOS SwiftUI Xcode 工程（LectureCopilot.xcodeproj） ==="
XCODEGEN_BIN="$(command -v xcodegen || true)"
if [[ -z "$XCODEGEN_BIN" && -x /opt/homebrew/bin/xcodegen ]]; then
  XCODEGEN_BIN="/opt/homebrew/bin/xcodegen"
fi
if [[ -n "$XCODEGEN_BIN" && -f "$SCRIPT_DIR/ipad-app/project.yml" ]]; then
  (cd "$SCRIPT_DIR/ipad-app" && "$XCODEGEN_BIN" generate)
  echo "✅ 已生成 Xcode 工程：$SCRIPT_DIR/ipad-app/LectureCopilot.xcodeproj"
else
  echo "ℹ️ 暂未生成 .xcodeproj（安装 xcodegen 后在 $SCRIPT_DIR/ipad-app 运行 xcodegen generate 即可）"
fi

echo "=== [5/6] 写入并启动 macOS launchd 守护进程（com.fishpet.lecture） ==="
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fishpet.lecture</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$SCRIPT_DIR/server.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$SCRIPT_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>FISHPET_HUB_DATA_DIR</key>
    <string>$DATA_DIR</string>
    <key>LECTURE_COPILOT_DATA_DIR</key>
    <string>$LECTURE_DATA_DIR</string>
    <key>LECTURE_PYTHON_BIN</key>
    <string>$VENV_PY</string>
    <key>LECTURE_WHISPER_MODEL</key>
    <string>$WHISPER_MODEL</string>
    <key>LECTURE_HTTP_PORT</key>
    <string>$LECTURE_PORT</string>
    <key>PATH</key>
    <string>$VENV_DIR/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$LECTURE_DATA_DIR/launchd-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$LECTURE_DATA_DIR/launchd-stderr.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
launchctl kickstart -k "gui/$(id -u)/com.fishpet.lecture"

sleep 3
echo "=== [6/6] 状态自检 ==="
curl -fsS "http://127.0.0.1:$LECTURE_PORT/api/health" && echo ""

TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '127.0.0.1')"
echo ""
echo "🎉 M4 日语课堂实时副驾驶已就绪！"
echo "   • 网页控制台（传 PDF 课本 / 看实时要点）：http://${TS_IP:-$LAN_IP}:$LECTURE_PORT"
echo "   • 鉴权 Token：自动复用 $DATA_DIR/hub-config.json 中的 apiToken"
echo "   • 日志查看：tail -f $LECTURE_DATA_DIR/lecture.log"
echo "   • iPad 真后台 App 安装（3 步）："
echo "     1. 双击打开：$SCRIPT_DIR/ipad-app/LectureCopilot.xcodeproj"
echo "     2. Signing & Capabilities 选你的 Apple ID，插上 iPad 点 ▶ Run"
echo "     3. App 右上角齿轮填入 http://${TS_IP:-$LAN_IP}:$LECTURE_PORT 与 apiToken 即可开课！"
