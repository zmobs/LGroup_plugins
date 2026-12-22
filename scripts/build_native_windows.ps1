param(
  [string]$Configuration = "Release",
  [string]$OutDir = "",
  [string]$SignTool = "",
  [string]$Certificate = ""
)

$ErrorActionPreference = "Stop"

$pluginDir = Split-Path -Parent $PSScriptRoot
$nativeDir = Join-Path $pluginDir "native"
if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $OutDir = Join-Path $nativeDir "win-x64"
}

$buildDir = Join-Path $pluginDir "build/native/cmake"
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

cmake -S $nativeDir -B $buildDir -A x64
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

cmake --build $buildDir --config $Configuration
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
