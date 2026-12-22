# ScoreCut Studio (谱影工作台) One-Click Launcher (LAN 0.0.0.0)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  ScoreCut Studio · 谱影动态曲谱剪辑工作台" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# Start FastAPI backend on 0.0.0.0:8000
Write-Host "[1/2] 启动后端服务 (http://0.0.0.0:8000)..." -ForegroundColor Green
$BackendCmd = "Set-Location '$Root\backend'; uv run uvicorn app.main:app --host 0.0.0.0 --port 8000"
Start-Process pwsh -ArgumentList "-NoExit", "-Command", $BackendCmd

Start-Sleep -Seconds 2

# Start Vite frontend on 0.0.0.0:5173
Write-Host "[2/2] 启动前端工作台 (http://0.0.0.0:5173)..." -ForegroundColor Green
$FrontendCmd = "Set-Location '$Root\frontend'; pnpm dev"
Start-Process pwsh -ArgumentList "-NoExit", "-Command", $FrontendCmd

Start-Sleep -Seconds 3

$LanIps = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.PrefixOrigin -ne "WellKnown" } |
  Select-Object -ExpandProperty IPAddress -Unique

Write-Host ""
Write-Host "本机访问: http://127.0.0.1:5173" -ForegroundColor Yellow
foreach ($ip in $LanIps) {
  Write-Host "局域网访问: http://$($ip):5173" -ForegroundColor Cyan
}
Write-Host "提示：如果同局域网设备无法访问，请在 Windows 防火墙放行 TCP 5173 端口。" -ForegroundColor DarkGray

Start-Process "http://127.0.0.1:5173"
