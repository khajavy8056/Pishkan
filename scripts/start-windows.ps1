[CmdletBinding()]
param(
  [int]$Port = 0,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvFile = Join-Path $Root '.env.windows.local'
$DataDir = Join-Path $Root '.data'
$PidFile = Join-Path $DataDir 'pishkan-windows.pid'
$Stdout = Join-Path $DataDir 'pishkan-windows-server.log'
$Stderr = Join-Path $DataDir 'pishkan-windows-server-error.log'
$Entry = Join-Path $Root 'apps\api\dist\index.js'

if (-not (Test-Path $EnvFile)) { throw 'Local settings not found. Run Install-Pishkan-Windows.cmd first.' }
if (-not (Test-Path $Entry)) { throw 'The API executable does not exist; run the installer first so npm run build completes.' }
$Config = Get-Content -Raw -Path $EnvFile
if ($Port -le 0) {
  $Match = [regex]::Match($Config, '(?m)^PORT=(\d+)\s*$')
  if (-not $Match.Success) { throw 'PORT is not defined in .env.windows.local.' }
  $Port = [int]$Match.Groups[1].Value
}
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$env:PISHKAN_ENV_FILE = $EnvFile

try {
  $ExistingHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
  if ($ExistingHealth.ok -and $ExistingHealth.status -eq 'ok') {
    Write-Host "Pishkan is already running: http://127.0.0.1:$Port" -ForegroundColor Green
    if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
    return
  }
} catch { }

$Listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
if ($Listener) { throw "Port $Port is in use but does not answer as the Pishkan system. Check/stop the other app yourself; the installer does not kill processes." }

$ServerProcess = Start-Process -FilePath 'node' `
  -ArgumentList @('--experimental-sqlite', "`"$Entry`"") `
  -WorkingDirectory $Root `
  -WindowStyle Hidden `
  -RedirectStandardOutput $Stdout `
  -RedirectStandardError $Stderr `
  -PassThru
Set-Content -Path $PidFile -Value $ServerProcess.Id -Encoding ascii

$Healthy = $false
for ($Attempt = 0; $Attempt -lt 40; $Attempt++) {
  Start-Sleep -Milliseconds 500
  try {
    $Health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    if ($Health.ok -and $Health.status -eq 'ok') { $Healthy = $true; break }
  } catch { }
  $ServerProcess.Refresh()
  if ($ServerProcess.HasExited) { break }
}
if (-not $Healthy) {
  $Tail = if (Test-Path $Stderr) { (Get-Content $Stderr -Tail 20) -join "`n" } else { 'The error report is still empty.' }
  throw "The server did not come up on port $Port. Report: $Stderr`n$Tail"
}
Write-Host "Pishkan is ready: http://127.0.0.1:$Port (pid=$($ServerProcess.Id))" -ForegroundColor Green
if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
