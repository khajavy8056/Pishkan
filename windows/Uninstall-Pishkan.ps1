# Pishkan — uninstall the local Windows installation.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File windows\Uninstall-Pishkan.ps1            (interactive)
#   ... -KeepData                                            (remove shortcuts + build, keep .data)
#   ... -RemoveData -Force                                   (also delete the test database and uploads)
#
# What it does, in order:
#   1. stops the local server through the manager (graceful shutdown),
#   2. removes the desktop/start-menu shortcuts,
#   3. optionally deletes the local data (database, uploads, backups, settings).
#
# It NEVER touches the git history, it never deletes source files, and it asks
# before deleting any data. Backups are offered first.

param(
  [switch]$KeepData,
  [switch]$RemoveData,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DataDir = Join-Path $RepoRoot '.data'
$EnvFile = Join-Path $RepoRoot '.env.windows.local'

function Write-Step([string]$Text) { Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "  ✓ $Text" -ForegroundColor Green }
function Write-Warn([string]$Text) { Write-Host "  ! $Text" -ForegroundColor Yellow }

Write-Host 'Pishkan local uninstall' -ForegroundColor White
Write-Host "Folder: $RepoRoot"

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  Write-Step 'Stop the service'
  & $node.Source (Join-Path $PSScriptRoot 'lib\manager.mjs') stop --root $RepoRoot
  Write-Ok 'Stop request sent.'
  Write-Step 'Remove the LAN firewall rule'
  $lanOutput = & $node.Source (Join-Path $PSScriptRoot 'lib\manager.mjs') firewall-remove --root $RepoRoot --json 2>&1
  $lanLine = $lanOutput | Where-Object { "$_" -like 'RESULT_JSON:*' } | Select-Object -Last 1
  if ($lanLine) {
    try {
      $lanResult = ("$lanLine".Substring(12) | ConvertFrom-Json)
      if ($lanResult.ok) { Write-Ok ([string]$lanResult.message) }
      else { Write-Warn ([string]$lanResult.message) }
    } catch { Write-Warn 'The firewall rule state could not be read; to clean it up, run the uninstaller as Administrator.' }
  } else {
    Write-Warn 'The firewall rule was not removed; run the uninstaller as Administrator.'
  }
} else {
  Write-Warn 'Node.js was not found; if the service is running, close it from Task Manager.'
}

Write-Step 'Remove the shortcuts'
& (Join-Path $PSHOME 'powershell.exe') -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Create-Shortcuts.ps1') -Remove
Write-Ok 'Shortcuts removed.'

if ($RemoveData) { $KeepData = $false }
if (-not $KeepData -and -not $RemoveData) {
  $answer = Read-Host 'Also delete the test data (database, files, backups)? (y/N)'
  if ($answer -match '^(y|Y|ب|بله)$') { $RemoveData = $true } else { $KeepData = $true }
}

if ($RemoveData) {
  if (Test-Path $DataDir) {
    $backupTarget = Join-Path ([Environment]::GetFolderPath('MyDocuments')) ('Pishkan-backup-' + (Get-Date).ToString('yyyyMMdd-HHmm'))
    Write-Step 'Back up the current data before deleting'
    try {
      if (-not (Test-Path $backupTarget)) { New-Item -ItemType Directory -Force -Path $backupTarget | Out-Null }
      Copy-Item -Path (Join-Path $DataDir '*') -Destination $backupTarget -Recurse -Force -ErrorAction SilentlyContinue
      Copy-Item -Path $EnvFile -Destination $backupTarget -Force -ErrorAction SilentlyContinue
      Write-Ok "Backup copied: $backupTarget"
      Write-Warn 'This backup includes the environment file (encryption key); keep it somewhere safe.'
    } catch {
      Write-Warn "Creating the backup failed: $($_.Exception.Message)"
      if (-not $Force) {
        $continue = Read-Host 'Continue without a backup? (y/N)'
        if ($continue -notmatch '^(y|Y)$') { Write-Warn 'Data deletion cancelled.'; return }
      }
    }
  }
  Write-Step 'Delete local data'
  if (Test-Path $DataDir) { Remove-Item -Recurse -Force $DataDir; Write-Ok "Data folder deleted: $DataDir" }
  if (Test-Path $EnvFile) { Remove-Item -Force $EnvFile; Write-Ok 'Local environment file deleted.' }
} else {
  Write-Step 'Local data was kept'
  Write-Ok "The database and files remain in $DataDir."
}

Write-Host "`nUninstall finished." -ForegroundColor White
Write-Host 'The project source files are untouched; to remove everything, delete the project folder yourself.' -ForegroundColor Gray
