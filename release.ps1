<#
.SYNOPSIS
  ScoreCut Studio 一键发版脚本：递增版本号 -> 本地打包 -> Git 提交打 Tag -> gh 发布 GitHub Release

.EXAMPLE
  .\release.ps1 -Bump patch -Notes "修复跨行延音线；优化简谱倚音间距"
  .\release.ps1 -Version 1.1.0 -Notes "新增多声部打印导出"
  .\release.ps1 -Version 1.0.0 -SkipBuild -Notes "首个正式版"
#>
param(
  [string]$Version = "",
  [ValidateSet("patch", "minor", "major", "")]
  [string]$Bump = "",
  [string]$Notes = "",
  [switch]$Draft,
  [switch]$SkipBuild,
  [switch]$Cloud
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

# 1. Pre-flight checks
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  throw "未检测到 gh CLI，请先安装 GitHub CLI 并执行 gh auth login。"
}
gh auth status | Out-Null

$DesktopPkgPath = Join-Path $Root "desktop\package.json"
$FrontendPkgPath = Join-Path $Root "frontend\package.json"

function Read-JsonVersion([string]$path) {
  return (Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json).version
}

function Set-JsonVersion([string]$path, [string]$newVer) {
  $raw = Get-Content $path -Raw -Encoding UTF8
  $updated = [regex]::Replace($raw, '("version"\s*:\s*")[^"]+(")', "`${1}$newVer`${2}", 1)
  [System.IO.File]::WriteAllText($path, $updated, [System.Text.UTF8Encoding]::new($false))
}

$CurrentVer = Read-JsonVersion $DesktopPkgPath

if (-not $Version) {
  if (-not $Bump) {
    throw "请指定 -Version (如 1.0.1) 或 -Bump (patch|minor|major)。当前版本为 $CurrentVer。"
  }
  $parts = $CurrentVer.Split(".") | ForEach-Object { [int]$_ }
  if ($parts.Count -lt 3) { throw "无法解析当前版本号: $CurrentVer" }
  switch ($Bump) {
    "major" { $parts[0] += 1; $parts[1] = 0; $parts[2] = 0 }
    "minor" { $parts[1] += 1; $parts[2] = 0 }
    "patch" { $parts[2] += 1 }
  }
  $Version = "$($parts[0]).$($parts[1]).$($parts[2])"
}

$Version = $Version.TrimStart("v", "V")
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
  throw "版本号格式无效: $Version（应为 X.Y.Z，例如 1.0.1）"
}

$Tag = "v$Version"
Write-Host "=================================================" -ForegroundColor Cyan
Write-Host "  准备发布 ScoreCut Studio $Tag (当前: v$CurrentVer)" -ForegroundColor Cyan
Write-Host "=================================================" -ForegroundColor Cyan

# Check existing tag / release collision
$existingTag = git tag -l $Tag
if ($existingTag) {
  throw "Git Tag $Tag 已存在，请更换更高版本号。"
}

# 2. Bump package versions
if ($Version -ne $CurrentVer) {
  Write-Host "[1/5] 更新版本号 -> $Version" -ForegroundColor Green
  Set-JsonVersion $DesktopPkgPath $Version
  if (Test-Path $FrontendPkgPath) {
    Set-JsonVersion $FrontendPkgPath $Version
  }
} else {
  Write-Host "[1/5] 保持版本号 $Version" -ForegroundColor Green
}

# 3. Cloud Release Mode (GitHub Actions Windows runner — avoids slow home-network 238MB upload timeouts!)
if ($Cloud) {
  Write-Host "[2/3] 提交版本号与 Tag $Tag..." -ForegroundColor Green
  git add -A
  $status = git status --porcelain
  if ($status) { git commit -m "release: $Tag" }
  git tag -a $Tag -m "ScoreCut Studio $Tag"
  git push origin HEAD
  git push origin $Tag
  Write-Host "[3/3] 触发 GitHub Actions 云端 Windows 打包并发布 Release $Tag..." -ForegroundColor Green
  $ReleaseNotes = if ($Notes) { $Notes } else { "ScoreCut Studio $Tag 更新版本（支持客户端内一键自动检测与更新）。" }
  gh workflow run release.yml -f version="$Version" -f notes="$ReleaseNotes"
  Write-Host "已触发云端发版！查看进度：gh run watch 或访问 https://github.com/mimizmi/scorecut-studio/actions" -ForegroundColor Yellow
  exit 0
}

# 3. Local Build Windows installer + latest.yml + blockmap
if (-not $SkipBuild) {
  Write-Host "[2/5] 构建桌面客户端安装包与 latest.yml..." -ForegroundColor Green
  & "$Root\build-desktop.ps1"
} else {
  Write-Host "[2/5] 跳过打包 (-SkipBuild)" -ForegroundColor Yellow
}

$DistDir = Join-Path $Root "dist-desktop"
$SetupExe = Join-Path $DistDir "ScoreCut-Studio-Setup-$Version.exe"
$Blockmap = "$SetupExe.blockmap"
$LatestYml = Join-Path $DistDir "latest.yml"

foreach ($f in @($SetupExe, $Blockmap, $LatestYml)) {
  if (-not (Test-Path $f)) {
    throw "缺少发布产物: $f`n请先确保打包成功且版本号与 package.json 一致。"
  }
}

# 4. Commit & tag & push
Write-Host "[3/5] 提交版本改动并推送 Tag $Tag..." -ForegroundColor Green
git add -A
$status = git status --porcelain
if ($status) {
  git commit -m "release: $Tag"
}
git tag -a $Tag -m "ScoreCut Studio $Tag"
git push origin HEAD
git push origin $Tag

# 5. Publish GitHub Release via gh
Write-Host "[4/5] 通过 gh 创建 GitHub Release ($Tag) 并上传安装包/Blockmap/latest.yml..." -ForegroundColor Green
$ReleaseNotes = if ($Notes) { $Notes } else { "ScoreCut Studio $Tag 更新版本（支持客户端内一键自动检测与更新）。" }
$ghArgs = @(
  "release", "create", $Tag,
  $SetupExe, $Blockmap, $LatestYml,
  "--title", "ScoreCut Studio $Tag",
  "--notes", $ReleaseNotes
)
if ($Draft) { $ghArgs += "--draft" }

& gh @ghArgs

Write-Host "[5/5] 发布完成！" -ForegroundColor Yellow
gh release view $Tag --json url,tagName,assets --jq '{tag: .tagName, url: .url, assets: [.assets[].name]}'
