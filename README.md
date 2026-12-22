# ScoreCut Studio（谱影动态曲谱剪辑工作台）

一款简洁、完备、类似专业剪辑软件（NLE）的动态曲谱编辑与演奏跟奏视频制作工具。

## 核心功能

- **多形态曲谱上传与识别（OMR v2 融合架构）**
  - **DeepSeek 1M + 专用 OCR 融合识谱**：结合官方 `/v1/tools/ocr`（`rich_layout_recognition` 版面文字与坐标定位）、**高清防缩放横向切条**（将整页沿行间留白切分为 `<1.55M` 像素条带，绕过视觉编码器单图 `~1300×1300` 自动缩小，完整保留高低音点、减时线、倚音斜杠与一二房子括号）、`deepseek-flash` **1M 上下文全曲合批 + 最高 384K SSE 流式输出**（支持 `reasoning_effort` 与大文件 `/files` API），再由本地**确定性简谱/五线谱乐理编译器**精确换算 15 个调号的音高与拍数校验；同时兼容 OpenAI / Gemini / 本地 Ollama。
  - **本地离线五线谱快识**：支持自适应局部对比度去阴影二值化、谱线去除、高低音钢琴大谱表自动配对与符杠时值估计。
  - **数字乐谱直接导入与导出**：支持 **MusicXML** (`.xml` / `.musicxml` / `.mxl`)、**MIDI** (`.mid` / `.midi`)、**ABC** (`.abc` / 文本粘贴) 双向编辑与导出。
  - **音频自动旋律扒谱**：基于 YIN 基频追踪与自动节拍网格，将单音旋律音频直接转化为可编辑且与音频对齐的曲谱。
- **五线谱为主 + 简谱/和弦双视图**
  - 采用专业出版级 SMuFL **Bravura** 音乐字体排版，支持单行高/低/中音谱表及钢琴高低音大谱表（含花括号、斜杠符尾/连梁、延音线、连奏线、力度、奏法、和弦标记与中英文歌词）。
  - 一键切换 **五线谱 / 五线谱+简谱 / 纯简谱** 视图，简谱自动支持首调 (`1=当前调`) 与固定调 (`1=C`)。
- **高效上手 + 完备的曲谱编辑**
  - 底部提供 **QuickInputPad 快捷音符与标记盘**，简谱模式下支持键盘 `1–7` 直输音高、`0` 休止、`+/-` 切换低/中/高八度、`←/→` 选音、`Alt+1–6` 改时值；五线谱模式支持 `A–G` 输音、`1–6` 改时值、Shift+点击叠和弦音。
  - 支持右键菜单与「反复/小节」专属页签添加 `||:` / `:||`（含多遍反复）、跨小节/跨行/跨页 1·2 房子括号、前奏括号 `( / )`、倚音、`Segno` / `Coda` / `D.S.` / `D.C.` / `Fine`，并支持实时可点击的「实际播放顺序预览」。
  - 支持导入 OMR 原谱后左侧 **「对照原谱」** 分屏核对修改。
- **剪辑式多轨音频时间轴与自动同步**
  - 多轨音频导入（MP3/WAV/FLAC/M4A/OGG），支持波形可视化、轨道静音/独奏/音量、拖拽偏移与首尾裁剪，小节同步轨按实际反复播放步骤展开显示。
  - **音频自动识别**：导入即自动分析 BPM、节拍点、小节重拍与调性，支持「一键对齐曲谱小节」以及**手动拖拽每个小节的音频同步锚点**（完美兼容含 Rubato 自由速度的真人演奏录音）。
  - 内置 WebAudio 钢琴示范音与节拍器，边编边听。
- **动态跟奏视频导出（FFmpeg H.264 / AAC MP4）**
  - 支持适合演奏者看谱的 **翻页高亮模式** 与 **纵向滚动模式**（反复跳转时自动平滑回滑至目标行，暂停时支持滚轮浏览）。
  - 支持预备拍视觉与节拍器倒计时、4 套演奏主题（温暖纸白/纯净白/暗黑舞台/午夜深蓝）、1080p/720p/2K 横屏与 9:16 竖屏，多轨音频精准混音封装 MP4。
- **本地项目管理**
  - 项目数据与媒体资源保存在 `backend/data/projects/`，支持模板新建、保存、副本另存、重命名、切换与删除。

## 快速启动

环境要求：Node.js 20+、pnpm、Python 3.11+、uv、FFmpeg。

```powershell
# 一键启动前后端并打开浏览器
.\start.ps1
```

或分窗口手动启动：

```powershell
# 终端 1：启动后端 (监听 0.0.0.0:8000)
cd backend
uv sync
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000

# 终端 2：启动前端 (监听 0.0.0.0:5173，同局域网设备访问 http://<本机IP>:5173)
cd frontend
pnpm install
pnpm dev
```

## 独立 Windows 桌面客户端

已内置完整的独立桌面版打包方案（Electron + PyInstaller 独立后端 + 内置 FFmpeg，无需目标电脑安装 Python/Node/FFmpeg）：

- **安装程序**：`dist-desktop/ScoreCut-Studio-Setup-1.0.0.exe`（标准 Windows 安装向导，自动创建桌面快捷方式）
- **免安装绿色版**：`dist-desktop/win-unpacked/ScoreCut Studio.exe`（双击直接运行）
- **重新打包**：在项目根目录执行 `.\build-desktop.ps1`
- **自动更新（GitHub Releases）**：桌面端内置 `electron-updater`，启动后会在后台静默检查 [`mimizmi/scorecut-studio`](https://github.com/mimizmi/scorecut-studio/releases) 最新版本；也可点击顶部版本号徽章或菜单栏 **「帮助 → 检查更新」** 立即检测、查看更新日志并一键下载安装（安装前自动终止内置后台进程，项目数据与导出视频完整保留）。
- 桌面端同样监听 `0.0.0.0`（默认端口 `18765`），可通过顶部菜单栏 **「局域网共享」** 一键复制共享地址给家庭成员访问；项目数据与导出视频保存在 `%APPDATA%\ScoreCut Studio\data`。

## 使用 `gh` 发布新版本（迭代测试工作流）

确保本地已登录 `gh auth login` 后，在项目根目录执行一条命令即可完成「递增版本号 → 打包安装包 / blockmap / `latest.yml` → Git 提交与 Tag 推送 → `gh release create` 发布」：

```powershell
# 补丁版本（如 1.0.0 -> 1.0.1）
.\release.ps1 -Bump patch -Notes "修复了xxx；优化了xxx"

# 次版本（如 1.0.1 -> 1.1.0）
.\release.ps1 -Bump minor -Notes "新增xxx功能"

# 指定版本号
.\release.ps1 -Version 1.2.0 -Notes "更新说明"

# 若本地网络上传 200MB+ 安装包超时，可改用 GitHub Actions 云端 Windows 打包直传
.\release.ps1 -Bump patch -Cloud -Notes "云端构建发版说明"
```

此外也提供了 [.github/workflows/release.yml](.github/workflows/release.yml) 供需要时在 GitHub Actions 页面手动触发云端 Windows 构建发版。
