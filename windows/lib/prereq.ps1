# Pishkan — prerequisite helper (Node.js runtime).
#
# Used by the graphical installer only; it is the single piece of the setup that
# cannot be written in Node.js (it has to install Node.js itself).
#
# Order of preference:
#   1. winget (present on Windows 10 1809+ with App Installer) — official package
#      OpenJS.NodeJS.LTS, silent, no interaction.
#   2. Direct download of the official MSI from nodejs.org/dist, verified against
#      SHASUMS256.txt before running msiexec — works when winget is absent
#      (Windows Server, LTSC, Store removed, offline policy).
#
# Nothing is installed silently without the user pressing the button, and every
# failure returns a bilingual message instead of throwing an unhandled exception.

# Bilingual messages: the graphical installer renders this text in a Persian
# window (PISHKAN_LANG=fa is set by the GUI host), while the console bootstrap
# (ensure-node.ps1) prints to a plain terminal, which stays English by default.
$script:PishkanLang = $env:PISHKAN_LANG
if (-not $script:PishkanLang) { $script:PishkanLang = 'en' }
function Bi ([string]$Fa, [string]$En) { if ($script:PishkanLang -match '^fa') { $Fa } else { $En } }

$script:RequiredNodeVersion = '22.22.2'

function Get-RequiredNodeVersion { return $script:RequiredNodeVersion }

# An installer must be able to elevate itself for the one action that needs it
# (a machine-wide MSI). Everything else runs unprivileged.
function Test-PishkanElevated {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

# Where node.exe lives after an installation, even when PATH is stale.
function Get-PishkanNodePath {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($candidate in @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

function Get-PishkanNodeVersion {
  $node = Get-PishkanNodePath
  if (-not $node) { return '' }
  try { return (& $node -p "process.versions.node" 2>$null) } catch { return '' }
}

function Test-NodeVersion {
  param([string]$Version)
  if (-not $Version) { return $false }
  try {
    $current = [version]($Version.TrimStart('v'))
    return ($current -ge [version]$script:RequiredNodeVersion)
  } catch {
    return $false
  }
}

function Update-SessionPath {
  # A freshly installed Node.js is not in the PATH of the already running
  # PowerShell process; read it back from the registry instead of asking the
  # user to log out.
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = ($machine + ';' + $user)
}

function Get-NodeInstallSummary {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) {
    $version = (& node -p "process.versions.node" 2>$null)
    if (Test-NodeVersion $version) { return (Bi "Node.js $version نصب است." "Node.js $version is installed.") }
    return (Bi "Node.js $version قدیمی است (حداقل $script:RequiredNodeVersion لازم است)." "Node.js $version is too old (at least $script:RequiredNodeVersion is required).")
  }
  return (Bi 'Node.js نصب نیست.' 'Node.js is not installed.')
}

function Install-NodeWithWinget {
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) { return @{ ok = $false; message = (Bi 'winget در دسترس نیست.' 'winget is not available.') } }
  try {
    $process = Start-Process -FilePath $winget.Source -ArgumentList @(
      'install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--silent',
      '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
    ) -Wait -PassThru -NoNewWindow
    Update-SessionPath
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($node) {
      $version = (& node -p "process.versions.node" 2>$null)
      if (Test-NodeVersion $version) { return @{ ok = $true; message = (Bi "Node.js $version با winget نصب شد." "Node.js $version was installed with winget.") } }
      return @{ ok = $false; message = (Bi "winget نسخه $version را نصب کرد که قدیمی است." "winget installed version $version, which is too old.") }
    }
    return @{ ok = $false; message = (Bi "winget با کد $($process.ExitCode) تمام شد ولی node در PATH پیدا نشد." "winget exited with code $($process.ExitCode) but node was not found on PATH.") }
  } catch {
    return @{ ok = $false; message = (Bi "نصب با winget ناموفق بود: $($_.Exception.Message)" "Installation with winget failed: $($_.Exception.Message)") }
  }
}

function Install-NodeWithMsi {
  param([string]$Architecture = 'x64')
  $temp = Join-Path $env:TEMP ("pishkan-node-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $temp | Out-Null
  $msi = Join-Path $temp 'node.msi'
  $sums = Join-Path $temp 'SHASUMS256.txt'
  $file = "node-v$script:RequiredNodeVersion-$Architecture.msi"
  $base = "https://nodejs.org/dist/v$script:RequiredNodeVersion"
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -OutFile $sums -UseBasicParsing -TimeoutSec 60
    Invoke-WebRequest -Uri "$base/$file" -OutFile $msi -UseBasicParsing -TimeoutSec 900
    $expected = $null
    foreach ($line in Get-Content $sums) {
      if ($line -match ([regex]::Escape($file) + '$')) {
        $expected = ($line -split '\s+')[0]
        break
      }
    }
    if (-not $expected) { return @{ ok = $false; message = (Bi 'چک‌سام رسمی برای فایل نصب پیدا نشد.' 'The official checksum for the installer file was not found.') } }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $msi).Hash.ToLower()
    if ($actual -ne $expected.ToLower()) {
      return @{ ok = $false; message = (Bi 'چک‌سام فایل دانلودشده با مقدار رسمی یکسان نیست؛ نصب متوقف شد.' 'The downloaded file’s checksum does not match the official value; installation stopped.') }
    }
    # A machine-wide MSI needs an elevated token. Without it msiexec returns 1603
    # and the user only sees "installation failed"; with -Verb RunAs Windows shows
    # the UAC prompt once, which is what a person expects from a setup program.
    $msiArgs = @('/i', "`"$msi`"", '/qn', '/norestart')
    if (Test-PishkanElevated) {
      $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait -PassThru
    } else {
      $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Verb RunAs -Wait -PassThru
    }
    Update-SessionPath
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($node) {
      $version = (& node -p "process.versions.node" 2>$null)
      if (Test-NodeVersion $version) { return @{ ok = $true; message = (Bi "Node.js $version از نصب‌کننده رسمی نصب شد." "Node.js $version was installed from the official installer.") } }
    }
    return @{ ok = $false; message = (Bi "نصب‌کننده MSI با کد $($process.ExitCode) تمام شد ولی Node.js در PATH پیدا نشد. PowerShell را ببندید و دوباره باز کنید." "The MSI installer exited with code $($process.ExitCode) but Node.js was not found on PATH. Close PowerShell and open it again.") }
  } catch {
    return @{ ok = $false; message = (Bi "دریافت یا نصب Node.js ناموفق بود: $($_.Exception.Message)" "Downloading or installing Node.js failed: $($_.Exception.Message)") }
  } finally {
    Remove-Item -Recurse -Force -Path $temp -ErrorAction SilentlyContinue
  }
}

function Install-NodeRuntime {
  param([switch]$PreferMsi)
  $architecture = 'x64'
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $architecture = 'arm64' }

  if (Get-Command node -ErrorAction SilentlyContinue) {
    $version = (& node -p "process.versions.node" 2>$null)
    if (Test-NodeVersion $version) { return @{ ok = $true; message = (Bi "Node.js $version از قبل نصب است." "Node.js $version is already installed.") } }
  }

  $attempts = @()
  if (-not $PreferMsi) { $attempts += 'winget' }
  $attempts += 'msi'

  $messages = @()
  foreach ($method in $attempts) {
    if ($method -eq 'winget') {
      $result = Install-NodeWithWinget
    } else {
      $result = Install-NodeWithMsi -Architecture $architecture
    }
    $messages += "[$method] $($result.message)"
    if ($result.ok) { return @{ ok = $true; message = ($messages -join "`n") } }
  }
  return @{ ok = $false; message = ($messages -join "`n") }
}


<#
One call that makes the machine ready to run the installer: Node.js of the
required version and npm (which ships with it). No dialog, no "please press the
button" — the product decides. `-Force` re-installs even when Node looks fine
(used to repair a broken installation).

Returns @{ ok; message; node; version; installed }
#>
function Ensure-NodeRuntime {
  param([switch]$Force)

  $version = Get-PishkanNodeVersion
  if (-not $Force -and (Test-NodeVersion $version)) {
    $node = Get-PishkanNodePath
    # npm ships next to node.exe; checking the file is enough and does not depend
    # on a PATH that a fresh installation may not have refreshed yet.
    $npmOk = $false
    if ($node) {
      $npmCmd = Join-Path (Split-Path $node -Parent) 'npm.cmd'
      $npmOk = (Test-Path $npmCmd) -or [bool](Get-Command npm -ErrorAction SilentlyContinue)
    }
    if (-not $npmOk) {
      # npm is bundled with Node; if it is missing the installation is damaged.
      $repair = Install-NodeRuntime -PreferMsi
      return @{ ok = $repair.ok; message = ((Bi "npm پیدا نشد؛ Node.js دوباره نصب شد.`n" "npm was not found; Node.js was installed again.`n") + $repair.message); node = (Get-PishkanNodePath); version = (Get-PishkanNodeVersion); installed = $repair.ok }
    }
    return @{ ok = $true; message = (Bi "Node.js $version و npm از قبل نصب هستند." "Node.js $version and npm are already installed."); node = $node; version = $version; installed = $false }
  }

  if ($version -and -not (Test-NodeVersion $version)) {
    $intro = (Bi "Node.js $version قدیمی است (حداقل $script:RequiredNodeVersion لازم است)؛ نسخهٔ جدید نصب می‌شود." "Node.js $version is too old (at least $script:RequiredNodeVersion is required); the new version will be installed.")
  } else {
    $intro = (Bi 'Node.js نصب نیست؛ نسخهٔ رسمی به‌صورت خودکار نصب می‌شود.' 'Node.js is not installed; the official version will be installed automatically.')
  }
  $result = Install-NodeRuntime
  Update-SessionPath
  $newVersion = Get-PishkanNodeVersion
  $ok = Test-NodeVersion $newVersion
  return @{
    ok = $ok
    message = ($intro + "`n" + $result.message)
    node = (Get-PishkanNodePath)
    version = $newVersion
    installed = $ok
  }
}
