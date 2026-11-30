$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DataDir = Join-Path $Root '.data'
$PidFile = Join-Path $DataDir 'pishkan-windows.pid'
if (-not (Test-Path $PidFile)) {
  Write-Host 'No process id was saved; the database/files were not changed.' -ForegroundColor Yellow
  return
}
try { $ProcessId = [int](Get-Content -Raw $PidFile).Trim() }
catch { throw 'The process id is invalid. For safety, no process was stopped.' }
$Process = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
if (-not $Process) {
  Remove-Item $PidFile -Force
  Write-Host 'The server was already stopped.' -ForegroundColor Yellow
  return
}
$Expected = [regex]::Escape((Join-Path $Root 'apps\api\dist\index.js'))
if ($Process.Name -notmatch '^node(\.exe)?$' -or $Process.CommandLine -notmatch $Expected) {
  throw "PID $ProcessId no longer belongs to the Pishkan server; for safety it was not stopped."
}
Stop-Process -Id $ProcessId -ErrorAction Stop
Remove-Item $PidFile -Force
Write-Host 'The server is stopped; the SQLite database and uploaded files remain untouched.' -ForegroundColor Green
