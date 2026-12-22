# ScoreCut Studio - One-Click Standalone Windows Desktop Client Builder
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "=================================================" -ForegroundColor Cyan
Write-Host "  ScoreCut Studio 独立桌面客户端打包脚本 (Windows)" -ForegroundColor Cyan
Write-Host "=================================================" -ForegroundColor Cyan

# 1. Build frontend static bundle
Write-Host "[1/5] 构建前端静态资源..." -ForegroundColor Green
Push-Location "$Root\frontend"
pnpm build
Pop-Location

# 2. Generate app icon
Write-Host "[2/5] 生成应用图标..." -ForegroundColor Green
Push-Location "$Root\backend"
uv run python "$Root\desktop\scripts\make_icon.py"

# 3. Bundle Python backend with PyInstaller (--onedir for instant startup)
Write-Host "[3/5] 打包独立 Python 后端引擎 (PyInstaller)..." -ForegroundColor Green
$BackendOut = "$Root\desktop\resources\backend"
if (Test-Path $BackendOut) { Remove-Item -Recurse -Force $BackendOut }
uv run pyinstaller --noconfirm --clean --onedir --noconsole `
  --name scorecut-backend `
  --distpath "$Root\desktop\resources" `
  --workpath "$Root\backend\build_pyi" `
  --specpath "$Root\backend\build_pyi" `
  --hidden-import uvicorn.logging `
  --hidden-import uvicorn.loops `
  --hidden-import uvicorn.loops.auto `
  --hidden-import uvicorn.protocols `
  --hidden-import uvicorn.protocols.http `
  --hidden-import uvicorn.protocols.http.auto `
  --hidden-import uvicorn.protocols.http.h11_impl `
  --hidden-import uvicorn.protocols.http.httptools_impl `
  --hidden-import uvicorn.protocols.websockets `
  --hidden-import uvicorn.protocols.websockets.auto `
  --hidden-import uvicorn.protocols.websockets.websockets_impl `
  --hidden-import uvicorn.lifespan `
  --hidden-import uvicorn.lifespan.on `
  --hidden-import websockets `
  --hidden-import websockets.legacy `
  --hidden-import websockets.legacy.server `
  --hidden-import multipart `
  --hidden-import python_multipart `
  --exclude-module onnxruntime `
  --exclude-module pymupdf4llm `
  --exclude-module pymupdf_layout `
  --exclude-module networkx `
  --exclude-module tkinter `
  --exclude-module matplotlib `
  "$Root\backend\desktop_entry.py"

Move-Item -Path "$Root\desktop\resources\scorecut-backend" -Destination $BackendOut
Pop-Location

# 4. Stage frontend dist and FFmpeg binary
Write-Host "[4/5] 同步前端资源与内置 FFmpeg..." -ForegroundColor Green
$FrontendDst = "$Root\desktop\resources\frontend_dist"
if (Test-Path $FrontendDst) { Remove-Item -Recurse -Force $FrontendDst }
Copy-Item -Recurse "$Root\frontend\dist" $FrontendDst

$BinDst = "$Root\desktop\resources\bin"
New-Item -ItemType Directory -Force -Path $BinDst | Out-Null
$FfmpegSrc = (Get-Command ffmpeg).Source
Copy-Item -Force $FfmpegSrc (Join-Path $BinDst "ffmpeg.exe")

# 5. Build Electron standalone portable folder + Windows NSIS Installer
Write-Host "[5/5] 打包 Electron 桌面客户端 (绿色版 + NSIS 安装包)..." -ForegroundColor Green
Push-Location "$Root\desktop"
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
npx electron-builder --win nsis dir --publish never --config.electronDist=node_modules/electron/dist
Pop-Location

Write-Host ""
Write-Host "打包完成！产物目录: $Root\dist-desktop" -ForegroundColor Yellow
