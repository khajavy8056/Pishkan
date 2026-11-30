# Pishkan — automatic prerequisite bootstrap.
#
# Runs *before* the installer window when Node.js is missing or too old, so the
# goal «the installer installs whatever it needs» holds even on a bare Windows
# machine (no Node, no npm, no git):
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File windows\lib\ensure-node.ps1
#
# Order: winget (official OpenJS.NodeJS.LTS package) → official MSI from
# nodejs.org verified against SHASUMS256.txt, elevated with a single UAC prompt →
# clear English message (plain console). Exit code 0 means "node >= 22.22.2 is available now".
#
# Written for Windows PowerShell 5.1: ASCII source, UTF-8 BOM, CRLF (the linter
# in windows/lib/ps-lint.mjs enforces the encoding; the text is Persian).

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'prereq.ps1')

try {
  $result = Ensure-NodeRuntime
  foreach ($line in ($result.message -split "`n")) {
    if ($line.Trim()) { Write-Host $line }
  }
  if ($result.ok) {
    Write-Host ("Node.js {0} is ready: {1}" -f $result.version, $result.node)
    Write-Host 'You can now continue with the install.'
    exit 0
  }
  Write-Host 'Automatic Node.js installation failed.' -ForegroundColor Red
  Write-Host 'Alternatives:' -ForegroundColor Yellow
  Write-Host '  1) winget install --id OpenJS.NodeJS.LTS --exact'
  Write-Host '  2) Download from https://nodejs.org/en/download (version 22 LTS)'
  Write-Host 'Then run this file again.'
  exit 1
} catch {
  Write-Host ("Prerequisite error: " + $_.Exception.Message) -ForegroundColor Red
  exit 1
}
