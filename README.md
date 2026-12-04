# 给fu的（当前版本：`fu-v1.1`）

基于大肥鱼桌宠自用版定制的专属分支：**彻底免装 DeepSeek Harness（DSH）客户端**，内置 DeepSeek API 直连引擎（并完整剔除股票/外汇行情监控模块）。

## 版本约定

- **独立版本号**：从 **`1.0`（Tag：`fu-v1.1`）** 起步，沿 `fu-v1.1 → fu-v1.1 …` 递增，与自用版保持核心体验同步，始终剔除股票/外汇模块。
- **防误下载保护**：发布安装包一律标为 **Prerelease**，不影响公开版 `/releases/latest`，且默认关闭公开版强制自动覆盖。

## 首次使用（仅需 10 秒）

1. 双击启动大肥鱼，点右上角 **设置** → **「DeepSeek 直连（免装 DSH）」**；
2. 粘贴共用的 DeepSeek API Key（`sk-...`），点 **「测试连接并保存」**；
3. 密钥经 Windows 本机 DPAPI 加密隔离存于 `%APPDATA%\FishPet\user-accounts\deepseek-api.json`（仓库与安装包内零明文密钥），保存一次后永久生效。

## 核心能力（fu-v1.1）

- **全链路轻量化减负（内存大降 + 免装 .NET 10）**：Live2D 贴图无损重采样至最高 `2048px`、修复 `MIPMAP_TEXTURES` 误开并降遮罩至 `1024`、情绪看板关即释放进程；内置基于 Win10/11 原生 `.NET 4.8` 的无头按需温度传感桥 `fishpet-sensor.exe`（平时 `0 MB`），彻底移除 57 MB `.NET 10` 运行库，安装包大幅瘦身；

- **内置 DeepSeek API 直连引擎**：完全不需要安装 500 MB 的 DSH 客户端，支持流式对话、本地 6 轴情绪引擎与情绪仪表盘、主动陪伴、看屏问答，支持自定义 OpenAI 兼容接口地址与模型；
- **15 天陪伴对话归档（`.txt`）**：超 15 天对话自动以 UTF-8(BOM) `.txt` 归档至用户隔离区，设置页一键打开查看；
- **Apple iCloud CalDAV 双向日历 & 国内 GFW 网络加固**：主进程 `electron.net.fetch` 自动继承系统代理、iCloud 支持 `.com` / `.com.cn`（云上贵州）兜底、更新双镜像 + 天气三源定位；
- **通用预设错误弹窗（`window.PetErrorModal`）**、口语模糊触发与柔和对话提示词；
- **iOS Bark / Telegram 远程推送、备份保险箱 + MEGA 双重备份 + 持久化提醒中心**。

> 本分支已完整移除股票/外汇行情模块与外部 DSH 客户端依赖。
