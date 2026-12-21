# 大肥鱼 · Mac mini 24×7 永续家庭智能中枢（`fishpet-hub`）

纯 Node.js 无头常驻服务（零 Electron 依赖，常驻仅约 45～70 MB 内存），直接复用主仓库 `app/` 里的全部核心模块，并新增 Mac mini 家庭中枢专属能力：

- **24×7 Telegram Bot 永不断线**：`/brief`、`/market`、`/price`、`/game`、`/today`、`/cal`、`/route`、`/weather`、`/search`、`/remind`、`/backup`、`/logs`、陪聊与 BreezeBlue 外部原声语音；
- **`/wol` 一键局域网唤醒家里 ASUS 台式机**（自动探测开机上线回执）；
- **`/home`、`/ac` 与 `/clean` 智能家居直连**（本机 Home Assistant API，无缝接入小米 Hub 蓝牙设备、小米扫地机器人与 SwitchBot 红外老式空调，彻底告别国内版米家 1 小时时差）；
- **`/clip` 跨端私有剪贴板同步 + Tailscale HTTP API**（支持 iPhone「背面轻点」快捷指令 & 「嘿 Siri 问大肥鱼」）；
- **`/say` 实体音箱原声播报**（严格调用 BreezeBlue 外部声源 API + macOS `afplay`）；
- **`/update` 远程热更新**（`git pull` 后交由 `launchd KeepAlive` 10 秒内自动重启）。

---

## 一、在 Mac mini 上 3 步部署

```bash
# 1. 拉取仓库（若未装 Node.js 先运行 brew install node）
git clone -b asus-local https://github.com/JTomBall/dsh-edition.git ~/fishpet-hub

# 2. 一键安装 pmset 永不休眠 + launchd 永续守护进程
bash ~/fishpet-hub/mac-hub/setup-macmini.sh
```

## 二、从现有 Windows 迁移配置（1 分钟无缝衔接）

1. 在 Windows 上运行 `mac-hub\migrate-from-windows.ps1`（会生成桌面文件夹 `fishpet-hub-data-export`，自动填入你台式机的真实网卡 MAC 和 IP）；
2. 通过 AirDrop / U盘 / SMB 把文件夹内容复制到 Mac mini 的 `~/fishpet-hub-data/`；
3. 在 Mac mini 执行刷新重启：
   ```bash
   launchctl kickstart -k "gui/$(id -u)/com.fishpet.hub"
   ```
4. **避免双机抢 Bot**：在 Windows 桌宠设置里关闭 Telegram 轮询（或只让 Mac mini 跑 Telegram Bot），Windows 关机后 Bot 依然 24×7 在线！

---

## 三、iPhone 快捷指令玩法（走 Tailscale 内网，零公网暴露）

打开 Mac mini 的 `~/fishpet-hub-data/hub-config.json` 复制 `apiToken`，在 iPhone「快捷指令」新建：

1. **背面轻点两下 → 同步手机剪贴板到 Mac mini**：
   - 动作 1：`获取剪贴板`
   - 动作 2：`获取 URL 内容`
     - URL：`http://<MacMini的TailscaleIP>:18790/api/clip`
     - 方法：`POST`
     - 头部：`Authorization: Bearer <你的apiToken>`
     - 请求体（JSON）：`text` = 剪贴板
2. **「嘿 Siri，问大肥鱼」语音对话**：
   - 动作 1：`听写文本`
   - 动作 2：`POST http://<MacMini的TailscaleIP>:18790/api/ask`（JSON：`text` = 听写文本，`speakLocal` = `false`）
   - 动作 3：`获取词典值 text` → `朗读文本`

---

## 四、ASUS 台式机 `/wol` 一次性准备

1. **ASUS BIOS**：开机按 `Del` → `F7` → `Advanced` → `APM Configuration` → **`Power On By PCI-E` = `Enabled`**（`ErP Ready` = `Disabled`）；
2. **Windows 电源设置**：控制面板 → 电源选项 → 选择电源按钮的功能 → 取消勾选「启用快速启动」；
3. 在 Telegram 直接发 **`/wol`** 即可测试远程开机！
