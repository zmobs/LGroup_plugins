param(
  [string]$Configuration = "Release",
  [string]$PluginDir = "com.dobuilder.keyboard_music",
  [string]$OutDir = "",
  [string]$SignTool = "",
  [string]$Certificate = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$pluginDir = Join-Path $repoRoot $PluginDir
$nativeDir = Join-Path $pluginDir "native"
if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $OutDir = Join-Path $nativeDir "win-x64"
}

$buildDir = Join-Path $pluginDir "build/native/cmake"
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$cmake = (Get-Command cmake -ErrorAction SilentlyContinue).Source
if ([string]::IsNullOrWhiteSpace($cmake)) {
  $candidates = @(
    "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      $cmake = $candidate
      break
    }
  }
}
if ([string]::IsNullOrWhiteSpace($cmake)) {
  throw "未找到 cmake：请安装 Visual Studio Build Tools 的 C++ CMake 组件"
}

& $cmake -S $nativeDir -B $buildDir -G "Visual Studio 17 2022" -A x64
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& $cmake --build $buildDir --config $Configuration
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$exe = Get-ChildItem -Path $buildDir -Recurse -Filter "keyboard-music-host.exe" |
  Where-Object { $_.FullName -match [regex]::Escape($Configuration) } |
  Select-Object -First 1
if (-not $exe) {
  throw "未找到 keyboard-music-host.exe"
}

$target = Join-Path $OutDir "keyboard-music-host.exe"
Copy-Item $exe.FullName $target -Force

if (-not [string]::IsNullOrWhiteSpace($SignTool) -and
    -not [string]::IsNullOrWhiteSpace($Certificate)) {
  & $SignTool sign /fd SHA256 /f $Certificate $target
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$target.sha256" -Value $hash -Encoding ASCII
Write-Output "$target sha256=$hash"
