[CmdletBinding()]
param(
  [ValidateRange(0,65535)][int]$Port = 0,
  [switch]$IncludeDemoData,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvFile = Join-Path $Root '.env.windows.local'
$DataDir = Join-Path $Root '.data'
$Database = Join-Path $DataDir 'pishkan-windows.sqlite'
$CredentialsFile = Join-Path $DataDir 'initial-admin-credentials.txt'
$GeneratedConfiguration = $false
$PendingInitialCredentials = $false

function Write-Step([string]$Text) { Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "  ✓ $Text" -ForegroundColor Green }
function Write-Fail([string]$Text) { throw $Text }
function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}
function New-RandomHex([int]$Bytes) {
  $Buffer = [byte[]]::new($Bytes)
  $Rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $Rng.GetBytes($Buffer) } finally { $Rng.Dispose() }
  return [BitConverter]::ToString($Buffer).Replace('-', '')
}

Write-Host 'Pishkan — local Windows install (SQLite, for development and testing only)' -ForegroundColor White
Write-Host "Install path: $Root"

$Node = Get-Command node -ErrorAction SilentlyContinue
$Npm = Get-Command npm -ErrorAction SilentlyContinue
if (-not $Node -or -not $Npm) {
  Write-Fail 'Node.js or npm was not found. Install Node.js 22.22.2 or newer, close PowerShell and open it again.'
}
$NodeVersion = (& node -p "process.versions.node" 2>$null).Trim()
$MinimumNodeVersion = [version]'22.22.2'
try { $ParsedNodeVersion = [version]$NodeVersion } catch { Write-Fail "Could not detect the Node.js version: $NodeVersion" }
if ($ParsedNodeVersion -lt $MinimumNodeVersion) {
  Write-Fail "The installed Node.js version is $NodeVersion; 22.22.2 or newer is required."
}
Write-Ok "Node.js $NodeVersion"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
if (-not (Test-Path $EnvFile)) {
  if ($Port -le 0) { $Port = 3000 }
  if (Test-Path $Database) {
    Write-Fail 'A database exists but this install’s environment file was not found. To avoid a wrong connection or overwriting accounts, installation stopped; restore the environment file or a backup, or pick a separate empty folder for testing.'
  }
  $AdminPassword = 'Pk!7' + (New-RandomHex 16)
  $EncryptionKey = New-RandomHex 32
  $Config = @(
    'NODE_ENV=development'
    'DB_DRIVER=sqlite'
    "SQLITE_FILE=$($Database.Replace('\', '/'))"
    'HOST=127.0.0.1'
    "PORT=$Port"
    "APP_URL=http://127.0.0.1:$Port"
    "API_URL=http://127.0.0.1:$Port"
    "CORS_ORIGINS=http://127.0.0.1:$Port,http://localhost:$Port"
    'COOKIE_SECURE=false'
    "APP_ENCRYPTION_KEY=$EncryptionKey"
    'BOOTSTRAP_ADMIN_USERNAME=admin'
    "BOOTSTRAP_ADMIN_PASSWORD=$AdminPassword"
    'BOOTSTRAP_ADMIN_NAME=مدیر کل محلی'
    'DEMO_MODE=false'
  ) -join "`n"
  Write-Utf8NoBom $EnvFile ($Config + "`n")
  $CredentialText = @(
    'Initial super-admin credentials — for local development and testing only'
    'Username: admin'
    "Password: $AdminPassword"
    "Local address: http://127.0.0.1:$Port"
    'Do not publish this file or use it for production.'
  ) -join "`n"
  Write-Utf8NoBom $CredentialsFile ($CredentialText + "`n")
  $GeneratedConfiguration = $true
  $PendingInitialCredentials = $true
  Write-Ok 'New SQLite configuration and local random keys created.'
} else {
  $ExistingConfig = Get-Content -Raw -Path $EnvFile
  if ($ExistingConfig -notmatch '(?m)^DB_DRIVER=sqlite\s*$') {
    Write-Fail '.env.windows.local exists but DB_DRIVER is not sqlite; this installer only handles local SQLite data and will not change your existing settings.'
  }
  $PortMatch = [regex]::Match($ExistingConfig, '(?m)^PORT=(\d+)[ \t]*\r?$')
  if ($Port -le 0 -and $PortMatch.Success) { $Port = [int]$PortMatch.Groups[1].Value }
  elseif ($Port -gt 0 -and $PortMatch.Success -and $Port -ne [int]$PortMatch.Groups[1].Value) {
    $ExistingConfig = [regex]::Replace($ExistingConfig, '(?m)^PORT=\d+[ \t]*\r?$', "PORT=$Port")
    $ExistingConfig = [regex]::Replace($ExistingConfig, '(?m)^APP_URL=.*$', "APP_URL=http://127.0.0.1:$Port")
    $ExistingConfig = [regex]::Replace($ExistingConfig, '(?m)^API_URL=.*$', "API_URL=http://127.0.0.1:$Port")
    $ExistingConfig = [regex]::Replace($ExistingConfig, '(?m)^CORS_ORIGINS=.*$', "CORS_ORIGINS=http://127.0.0.1:$Port,http://localhost:$Port")
    Write-Utf8NoBom $EnvFile $ExistingConfig
    Write-Host "The local port changes to $Port; the database and accounts are kept." -ForegroundColor Yellow
  }
  if ($Port -le 0) { $Port = 3000 }
  $BootstrapMatch = [regex]::Match($ExistingConfig, '(?m)^BOOTSTRAP_ADMIN_PASSWORD=(.+)\s*$')
  if ($BootstrapMatch.Success -and (Test-Path $CredentialsFile)) {
    $AdminPassword = $BootstrapMatch.Groups[1].Value
    $PendingInitialCredentials = $true
  }
  Write-Ok 'Existing settings are kept; the password/account and database will not be reset.'
}

Write-Step 'Install locked dependencies'
Push-Location $Root
try {
  & npm ci
  if ($LASTEXITCODE -ne 0) { Write-Fail "npm ci failed (code $LASTEXITCODE). Check the network connection and registry.npmjs.org; no local data was deleted." }

  Write-Step 'Build the API and UI'
  & npm run build
  if ($LASTEXITCODE -ne 0) { Write-Fail "Build failed (code $LASTEXITCODE). Data files are untouched." }

  $env:PISHKAN_ENV_FILE = $EnvFile
  if ($GeneratedConfiguration) {
    Write-Step 'Create the database and run migrations, roles and the catalog'
    if ($IncludeDemoData) { & npm run seed --workspace apps/api -- --demo }
    else { & npm run seed --workspace apps/api -- --catalog-only }
    if ($LASTEXITCODE -ne 0) { Write-Fail "Creating the database/initial admin failed (code $LASTEXITCODE). Do not delete the data; check the error output." }
  } elseif ($IncludeDemoData) {
    Write-Host 'Demo data is not added to the existing install; to avoid mixing sample data with previous data, use an empty SQLite folder.' -ForegroundColor Yellow
  }

  Write-Step 'Start the local server'
  & (Join-Path $PSScriptRoot 'start-windows.ps1') -Port $Port -NoBrowser:$NoBrowser
  if ($LASTEXITCODE -ne 0) { Write-Fail 'The server did not start. The report is in .data\pishkan-windows-server.log.' }

  if ($PendingInitialCredentials) {
    # The bootstrap secret is no longer needed after the first admin was created.
    $Sanitized = Get-Content -Raw -Path $EnvFile
    $Sanitized = [regex]::Replace($Sanitized, '(?m)^BOOTSTRAP_ADMIN_PASSWORD=.*(?:\r?\n|$)', '')
    Write-Utf8NoBom $EnvFile $Sanitized
    Write-Host "`n================ Super-admin password ================" -ForegroundColor Yellow
    Write-Host 'Username: admin' -ForegroundColor White
    Write-Host "Password: $AdminPassword" -ForegroundColor White
    Write-Host "Saved locally: $CredentialsFile" -ForegroundColor Gray
    Write-Host 'After signing in, change this password from the staff/security section. The password is not in Git or the API.' -ForegroundColor Yellow
    Write-Host '==============================================='
  }

  Write-Host "`nPreview: http://127.0.0.1:$Port" -ForegroundColor Green
  Write-Host 'Staff/admin sign-in happens via the “Staff and admin sign-in” button. The database is in .data\pishkan-windows.sqlite.'
  if ($IncludeDemoData -and $GeneratedConfiguration) {
    Write-Host 'Demo data is enabled; the sample accounts are for local testing only: sara / Demo@12345, reza / Demo@12345, maryam / Demo@12345, hesam / Demo@12345.' -ForegroundColor Yellow
  }
} finally {
  Pop-Location
}
