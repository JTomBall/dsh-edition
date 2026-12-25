# DSH ↔ NapCatQQ 独立桥接部署指南（Windows & Mac mini 通用）

零外部 `npm` 依赖（直接用大肥鱼内置 Node 24 或系统 Node 22+ 运行），与大肥鱼本体完全解耦。

## 一、防风控安全红线（必读）
1. **必须用独立 QQ 小号登录 NapCatQQ**（绝对不要登录你的主力 QQ 大号）。
2. **NapCatQQ 必须直连家庭宽带网络**（切勿走海外代理/机场节点，异地 IP 秒触发冻结）。
3. **权限天然隔离**：
   - `ownerQQs`（你大号）私聊可直连本机 DSH（`work`/`chat`/`api` 可切）；
   - `allowedFriendQQs` 与 `allowedGroupIds`（好友/QQ 群）**强制走云端 DeepSeek API 安全沙箱**，零电脑文件/命令权限；
   - 未在白名单内的陌生人/群 100% 静默忽略。

## 二、Windows 主力机 3 分钟上线
1. 安装并启动 **NapCatQQ（Windows Shell 版）**，用 QQ 小号扫码登录。
2. 在 NapCat WebUI（默认 `http://127.0.0.1:6099/webui`）→ **网络配置 → 新建**：
   - 添加 **WebSocket 服务器**：监听 `127.0.0.1` 端口 `3001`，填一个自定义 `Token`；
   - （可选）添加 **HTTP 服务器**：监听 `127.0.0.1` 端口 `3000`，填相同 `Token`。
3. 首次双击 `start-windows.cmd` 会自动生成 `config.json`（已 gitignore）：
   - 把 `napcat.token` 改成你刚才在 NapCat 填的 `Token`；
   - 在 `whitelist.ownerQQs` 填入你的**主力 QQ 大号**；
   - （可选）要给好友或群用，填进 `allowedFriendQQs` / `allowedGroupIds`（API Key 会自动复用大肥鱼已保存的 `deepseek-balance.json`，无需重复填）。
4. 再次运行 `start-windows.cmd`，用你的 QQ 大号给小号发 `/status` 即可验收！

## 三、周六 Mac mini M4 Docker 迁移
Mac mini 到货后可直接用官方镜像跑 NapCat（ARM64 原生支持）：
```bash
docker run -d --name napcat --restart unless-stopped \
  -e ACCOUNT=<你的QQ小号> \
  -p 3000:3000 -p 3001:3001 -p 6099:6099 \
  -v ~/napcat-data/config:/app/napcat/config \
  -v ~/napcat-data/qq:/app/.config/QQ \
  mlikiowa/napcat-docker:latest
```
然后直接用 `node ~/fishpet-hub/qq-bridge/bridge.js` 启动即可（掉线超过 1 分钟自动通过 Telegram + Bark 叫你扫码）。

## 四、主人 QQ 常用命令
- `/status` — 查看 NapCat + DSH + DeepSeek 余额状态
- `/mode work|chat|api` — 切换 DSH 主工作区 / DSH 陪聊 / 云端 API 直连
- `/stop` — 中断当前正在执行的 DSH 任务
- `/balance` — 0 消耗查看 DeepSeek 实时余额
- `/new` — 清空云端 API 模式上下文
- `/help` — 查看指令帮助
