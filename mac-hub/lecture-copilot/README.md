# 大肥鱼 · M4 Mac mini 日语课堂实时副驾驶（Lecture Copilot）

专为 **「iPad 线下全日语上课（真后台录音） + 提前传 PDF 课本 + M4 Mac mini 本机零费用 GPU 转写」** 设计的个人专属课堂工具，自动衔接在无头大肥鱼（`setup-macmini.sh`）部署脚本之后运行。

---

## 核心特性

1. **真后台不断麦（iPadOS 原生 SwiftUI）**
   - 开启 `UIBackgroundModes: audio`，点「开始上课」后可直接切去 **GoodNotes / Notability / 电子书** 全屏记笔记甚至锁屏；
   - 支持 iPad **分屏（Split View）与侧拉小窗（Slide Over）**，随时从右侧划出来瞄一眼实时要点；
   - 每 **40 秒** 自动切段上传（约 240KB/段），教室 Wi-Fi 偶发抖动时自动本地排队续传，绝不丢课。
2. **M4 Apple Silicon 本机免费日语识别（`mlx-whisper`）**
   - 默认运行 `mlx-community/whisper-large-v3-turbo`（可在 `config.json` 切换 `kaiinui/kotoba-whisper-v2.0-mlx`）；
   - 自动静音检测 + 过滤 Whisper 常见日语幻觉词；
   - 自动注入**当前 PDF 课本提取的日语专有名词词表**作 `initial_prompt`，专业术语大幅纠偏。
3. **PDF 课本页码锚定（只抓书外干货 + 考点）**
   - 文字版 PDF 秒级按页提取（`pdftotext` / `pypdf`），扫描版 PDF 自动走 `pdftoppm + GLM-4V` 后台 OCR；
   - 实时捕捉老师口说的「32ページ」「次のページ」及术语重合度，自动标注 **📍 当前 P.XX**；
   - 书上已写的内容一行标页码带过，重点高亮 **老师口头补充的例子/推导、考点预警（テストに出る/大事/課題）、日语难词假名**。
4. **课中 2 大救场键 + 课后全自动归档**
   - **「❓ 刚才没听懂」**：一键结合课本对应页，用大白话拆解过去 90 秒老师讲的内容；
   - **「📷 拍黑板」**：随手拍板书/PPT，GLM-4V 识别公式与日语板书并锚定进当前时间轴；
   - **下课 30 秒**：自动合并去重生成完整 Markdown + 可打印 HTML 复习精讲（含 5 题自测），自动推送到 **Telegram** 并同步保存进 **Google Drive `LectureNotes/`**。

---

## 周六 Mac mini 一键部署流程

### 1. 部署无头大肥鱼 + 课堂副驾驶（一条命令全包）
```bash
git clone -b asus-local https://github.com/JTomBall/dsh-edition.git ~/fishpet-hub
bash ~/fishpet-hub/mac-hub/setup-macmini.sh
```
> 若无头大肥鱼之前已装好，只需单独跑课堂部署脚本：
> ```bash
> bash ~/fishpet-hub/mac-hub/lecture-copilot/setup-lecture-copilot.sh
> ```

### 2. 把 iPad 真后台 App 装进 iPad（约 2 分钟）
1. 在 Mac mini 上双击打开自动生成的工程：
   `~/fishpet-hub/mac-hub/lecture-copilot/ipad-app/LectureCopilot.xcodeproj`
2. 左侧选中 `LectureCopilot` → `Signing & Capabilities` → `Team` 选你的个人 Apple ID（免费账号即可）；
3. 用数据线连上 iPad，顶部目标选你的 iPad，点 **▶ Run**（首次在 iPad「设置 → 通用 → VPN与设备管理」点一下信任）；
4. 打开 iPad 上的 **「大肥鱼课堂」** → 右上角齿轮填入：
   - 服务器地址：`http://<MacMini的TailscaleIP>:18795`
   - API Token：`~/fishpet-hub-data/hub-config.json` 里的 `apiToken`

### 3. 三种传 PDF 课本的方式（任选）
- **iPad App 内**：点右上角「传课本」，直接从 iPad「文件」选 PDF；
- **浏览器网页**：打开 `http://<MacMiniIP>:18795` 拖拽上传；
- **Telegram 直接发**：把 PDF 发给大肥鱼机器人，附言写 **`课本`** 或 **`/lecture`** 即可自动入库建索引！

### 4. Telegram 快捷命令
- `/lecture` — 查看 M4 课堂引擎状态、当前上课进度与最近课堂
- `/lecture_books` — 查看已索引的 PDF 课本与日语术语数量
- `/lecture_finish` — 远程结束当前正在录制的课堂并立刻生成推送精讲笔记
