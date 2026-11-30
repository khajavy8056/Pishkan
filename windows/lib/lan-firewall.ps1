param(
  [Parameter(Mandatory = $true)][string]$RequestFile,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

# Bilingual messages: the GUI renders this text in a Persian window
# (PISHKAN_LANG=fa); the console/engine path stays English by default.
$script:PishkanLang = $env:PISHKAN_LANG
if (-not $script:PishkanLang) { $script:PishkanLang = 'en' }
function Bi ([string]$Fa, [string]$En) { if ($script:PishkanLang -match '^fa') { $Fa } else { $En } }

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Pragmatic LAN rule management for the office install. One narrow inbound
# ALLOW rule lets phones on the same Wi-Fi reach this install's Node server:
#   exact TCP port + this install's node.exe + RemoteAddress LocalSubnet,
#   on ANY firewall profile (home/office Wi-Fi is often categorised Public),
# plus it disables the classic killer: Windows' own program-scoped BLOCK rule
# for node.exe (created when someone once clicked "Cancel" on the firewall
# prompt), which would otherwise override any allow rule. Other pre-existing
# rules are reported, never treated as a reason to refuse setup.

function Write-Result([hashtable]$Payload) {
  $directory = Split-Path -Parent $ResultFile
  if ($directory -and -not (Test-Path $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
  $json = $Payload | ConvertTo-Json -Depth 5 -Compress
  [IO.File]::WriteAllText($ResultFile, $json, (New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false))
}

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-ContainsValue($Values, [string]$Expected) {
  foreach ($value in @($Values)) {
    if ([string]$value -ieq $Expected) { return $true }
  }
  return $false
}

function Test-CoversAllProfiles($Profile) {
  $text = ([string]$Profile).Trim()
  if ($text -ieq 'Any') { return $true }
  $values = @($text -split '[,; ]+' | Where-Object { $_ })
  return (Test-ContainsValue $values 'Domain') -and (Test-ContainsValue $values 'Private') -and (Test-ContainsValue $values 'Public')
}

function Test-PortCouldMatch($LocalPorts, [int]$Port) {
  foreach ($value in @($LocalPorts)) {
    $text = [string]$value
    if ($text -ieq 'Any' -or $text -eq '*') { return $true }
    if ($text -match '^\d+$' -and [int]$text -eq $Port) { return $true }
    if ($text -match '^(\d+)-(\d+)$' -and $Port -ge [int]$Matches[1] -and $Port -le [int]$Matches[2]) { return $true }
  }
  return $false
}

function Test-ExactPort($LocalPorts, [int]$Port) {
  $values = @($LocalPorts | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  if ($values.Count -ne 1 -or $values[0] -notmatch '^\d+$') { return $false }
  $parsedPort = 0
  if (-not [int]::TryParse($values[0], [ref]$parsedPort)) { return $false }
  return $parsedPort -eq $Port
}

function Test-ExactValueSet($Values, [string]$Expected) {
  $actual = @($Values | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  $required = @($Expected -split '[,; ]+' | Where-Object { $_ })
  if ($actual.Count -ne $required.Count) { return $false }
  foreach ($value in $required) {
    if (-not (Test-ContainsValue $actual $value)) { return $false }
  }
  return $true
}

function Get-FirewallProfilesInfo {
  try {
    $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore -Profile Domain,Private,Public -ErrorAction Stop)
  } catch {
    # Firewall service stopped/unreadable: nothing filters the traffic.
    return @{ allOff = $true; profiles = @() }
  }
  $list = @($profiles | ForEach-Object { @{
    name = [string]$_.Name
    enabled = ([string]$_.Enabled -in @('True', '1'))
    defaultInboundAction = [string]$_.DefaultInboundAction
  } })
  $enabledAny = @($list | Where-Object { $_.enabled }).Count -gt 0
  return @{ allOff = (-not $enabledAny); profiles = $list }
}

function Get-Rule([string]$Name) {
  return Get-NetFirewallRule -PolicyStore PersistentStore -Name $Name -ErrorAction SilentlyContinue
}

function Test-OwnAllowShape($Rule, [int]$Port, [string]$Program) {
  if (-not $Rule) { return $false }
  if ([string]$Rule.Enabled -notin @('True', '1')) { return $false }
  if ([string]$Rule.Direction -ne 'Inbound' -or [string]$Rule.Action -ne 'Allow') { return $false }
  if (-not (Test-CoversAllProfiles $Rule.Profile)) { return $false }
  if ([string]$Rule.EdgeTraversalPolicy -ne 'Block') { return $false }
  $portFilter = $Rule | Get-NetFirewallPortFilter
  if ([string]$portFilter.Protocol -notin @('TCP', '6')) { return $false }
  if (-not (Test-ExactPort $portFilter.LocalPort $Port)) { return $false }
  $appFilter = $Rule | Get-NetFirewallApplicationFilter
  if ([string]$appFilter.Program -ine $Program) { return $false }
  $addressFilter = $Rule | Get-NetFirewallAddressFilter
  if (-not (Test-ExactValueSet $addressFilter.RemoteAddress 'LocalSubnet')) { return $false }
  return $true
}

function Get-OwnRuleState([string]$RuleName, [int]$Port, [string]$Program) {
  $allow = Get-Rule "$RuleName-LanAllow"
  $legacyAllow = Get-Rule "$RuleName-PrivateAllow"
  $legacyBlock = Get-Rule "$RuleName-PublicBlock"
  return @{
    configured = (Test-OwnAllowShape $allow $Port $Program)
    allowRule = [bool]$allow
    legacyRules = ([bool]$legacyAllow -or [bool]$legacyBlock)
  }
}

# Enabled inbound BLOCK rules that would override our allow rule for this
# install: program-scoped to our node.exe (the classic Windows prompt rule),
# or an Any-program rule pinned to exactly our port. Returned for disabling.
function Find-BlockerRules([string]$RuleName, [int]$Port, [string]$Program) {
  $hits = @()
  try {
    $rules = @(Get-NetFirewallRule -PolicyStore ActiveStore -Enabled True -Direction Inbound -Action Block -ErrorAction Stop)
  } catch { return @() }
  foreach ($rule in $rules) {
    if ([string]$rule.Name -like "$RuleName-*") { continue }
    $appFilter = $rule | Get-NetFirewallApplicationFilter
    $ruleProgram = [string]$appFilter.Program
    $portFilter = $rule | Get-NetFirewallPortFilter
    if ([string]$portFilter.Protocol -notin @('Any', 'TCP', '6')) { continue }
    $ownProgram = $ruleProgram -ine 'Any' -and $ruleProgram -ieq $Program
    $exactAnyPort = $ruleProgram -ieq 'Any' -and (Test-ExactPort $portFilter.LocalPort $Port)
    if (($ownProgram -and (Test-PortCouldMatch $portFilter.LocalPort $Port)) -or $exactAnyPort) {
      $hits += $rule
    }
  }
  return $hits
}

try {
  $request = Get-Content -LiteralPath $RequestFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $action = [string]$request.action
  if ($action -notin @('ensure', 'remove', 'status')) { throw (Bi 'درخواست مدیریت فایروال معتبر نیست.' 'The firewall management request is invalid.') }

  $ruleName = [string]$request.ruleName
  if ($ruleName -notmatch '^PishkanLAN_[a-f0-9]{16}$') { throw (Bi 'شناسهٔ قانون فایروال معتبر نیست.' 'The firewall rule id is invalid.') }
  $port = 0
  if (-not [int]::TryParse([string]$request.port, [ref]$port) -or $port -lt 1024 -or $port -gt 65535) {
    throw (Bi 'شمارهٔ پورت LAN معتبر نیست.' 'The LAN port number is invalid.')
  }
  $program = [string]$request.program
  if (-not [IO.Path]::IsPathRooted($program) -or -not (Test-Path -LiteralPath $program -PathType Leaf)) {
    throw (Bi 'مسیر برنامهٔ Node.js معتبر نیست.' 'The Node.js program path is invalid.')
  }
  $program = [IO.Path]::GetFullPath($program)

  $allRuleNames = @("$ruleName-LanAllow", "$ruleName-PrivateAllow", "$ruleName-PublicBlock")
  $own = Get-OwnRuleState $ruleName $port $program

  if ($action -eq 'remove') {
    $exists = $false
    foreach ($name in $allRuleNames) { if (Get-Rule $name) { $exists = $true } }
    if (-not $exists) {
      Write-Result @{ ok = $true; removed = $false; message = (Bi 'قانون فایروال این نصب وجود نداشت.' 'The firewall rule for this install did not exist.') }
      exit 0
    }
    if (-not (Test-Administrator)) {
      throw (Bi 'برای حذف قانون LAN باید با دسترسی Administrator اجرا شود. خود برنامه در حالت loopback امن می‌ماند.' 'Removing the LAN rule must be run with Administrator privileges. The app itself stays safe on loopback.')
    }
    foreach ($name in $allRuleNames) {
      Get-NetFirewallRule -PolicyStore PersistentStore -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    }
    Write-Result @{ ok = $true; removed = $true; message = (Bi 'قانون‌های فایروال LAN این نصب حذف شدند.' 'The LAN firewall rules for this install were removed.') }
    exit 0
  }

  $profilesInfo = Get-FirewallProfilesInfo

  if ($action -eq 'status') {
    if ($profilesInfo.allOff) {
      Write-Result @{ ok = $true; configured = $own.configured; firewallOff = $true; profiles = $profilesInfo.profiles; message = (Bi 'فایروال Windows خاموش است؛ گوشی‌های همان شبکه بدون قانون هم می‌توانند وصل شوند.' 'The Windows firewall is off; phones on the same network can connect without a rule.') }
      exit 0
    }
    $blockerNames = @((Find-BlockerRules $ruleName $port $program) | ForEach-Object { [string]$_.DisplayName })
    $ok = $own.configured -and @($blockerNames).Count -eq 0
    $message = if ($ok) { Bi 'فایروال LAN آماده است؛ گوشی‌های همان Wi-Fi می‌توانند به این رایانه وصل شوند.' 'The LAN firewall is ready; phones on the same Wi-Fi can connect to this PC.' }
      elseif (@($blockerNames).Count -gt 0) { Bi "یک قانون «مسدودکننده» جلوی اتصال گوشی را می‌گیرد: $($blockerNames -join '، '). در Pishkan Manager دکمهٔ «باز کردن فایروال برای موبایل» را بزنید تا خنثی شود." "A blocker rule is preventing phones from connecting: $($blockerNames -join ', '). Press “Open firewall for mobile” in Pishkan Manager to neutralize it." }
      elseif ($own.allowRule -or $own.legacyRules) { Bi 'قانون فایروال LAN این نصب نیازمند به‌روزرسانی است؛ در Pishkan Manager دکمهٔ «باز کردن فایروال برای موبایل» را یک بار بزنید.' 'This install’s LAN firewall rule needs updating; press “Open firewall for mobile” once in Pishkan Manager.' }
      else { Bi 'قانون فایروال LAN هنوز ساخته نشده است؛ سرویس در حال اجراست، اما اگر گوشی وصل نشد در Pishkan Manager دکمهٔ «باز کردن فایروال برای موبایل» را بزنید.' 'The LAN firewall rule has not been created yet; the service is running, but if a phone cannot connect press “Open firewall for mobile” in Pishkan Manager.' }
    Write-Result @{ ok = $ok; configured = $own.configured; allowRule = $own.allowRule; blockers = @($blockerNames); profiles = $profilesInfo.profiles; message = $message }
    if ($ok) { exit 0 } else { exit 1 }
  }

  # ----- ensure -----
  if ($profilesInfo.allOff) {
    Write-Result @{ ok = $true; configured = $own.configured; created = $false; firewallOff = $true; profiles = $profilesInfo.profiles; message = (Bi 'فایروال Windows خاموش است و نیازی به ساخت قانون نیست؛ گوشی‌های همان شبکه می‌توانند وصل شوند.' 'The Windows firewall is off and no rule needs to be created; phones on the same network can connect.') }
    exit 0
  }

  $blockerRules = Find-BlockerRules $ruleName $port $program
  $needsWork = (-not $own.configured) -or $own.legacyRules -or @($blockerRules).Count -gt 0

  if (-not $needsWork) {
    Write-Result @{ ok = $true; configured = $true; created = $false; profiles = $profilesInfo.profiles; message = (Bi 'قانون LAN از قبل درست پیکربندی شده است.' 'The LAN rule is already configured correctly.') }
    exit 0
  }
  if (-not (Test-Administrator)) {
    if ($own.configured) {
      throw (Bi 'قانون اجازه ساخته شده است، اما یک قانون مسدودکنندهٔ قدیمی باید با دسترسی Administrator خنثی شود؛ در Pishkan Manager دکمهٔ «باز کردن فایروال برای موبایل» را بزنید و تأیید Windows را قبول کنید.' 'An allow rule was created, but an old blocker rule must be neutralized with Administrator privileges; press “Open firewall for mobile” in Pishkan Manager and accept the Windows confirmation.')
    }
    throw (Bi 'برای ساخت قانون LAN باید یک بار تأیید Administrator داده شود؛ در Pishkan Manager دکمهٔ «باز کردن فایروال برای موبایل» را بزنید و تأیید Windows را قبول کنید. سرویس بدون قانون هم در حال اجراست.' 'Creating the LAN rule needs one Administrator confirmation; press “Open firewall for mobile” in Pishkan Manager and accept the Windows prompt. The service keeps running even without the rule.')
  }

  foreach ($name in $allRuleNames) {
    Get-NetFirewallRule -PolicyStore PersistentStore -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  }

  New-NetFirewallRule -PolicyStore PersistentStore -Name "$ruleName-LanAllow" `
    -DisplayName 'Pishkan — دسترسی شبکهٔ محلی (موبایل)' -Group 'Pishkan LAN Access' -Enabled True `
    -Direction Inbound -Action Allow -Profile Domain,Private,Public -Protocol TCP -LocalPort $port `
    -RemoteAddress LocalSubnet -Program $program -EdgeTraversalPolicy Block | Out-Null

  $disabledBlockers = @()
  $stubbornBlockers = @()
  foreach ($rule in $blockerRules) {
    try {
      Disable-NetFirewallRule -Name $rule.Name -ErrorAction Stop
      $disabledBlockers += [string]$rule.DisplayName
    } catch {
      $stubbornBlockers += [string]$rule.DisplayName
    }
  }

  $verified = Get-OwnRuleState $ruleName $port $program
  if (-not $verified.configured) {
    Get-NetFirewallRule -PolicyStore PersistentStore -Name "$ruleName-LanAllow" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    throw (Bi 'راستی‌آزمایی قانون فایروال LAN ناموفق بود؛ قانون ساخته‌شده پاک شد.' 'Verifying the LAN firewall rule failed; the created rule was removed.')
  }
  if (@($stubbornBlockers).Count -gt 0) {
    Write-Result @{ ok = $false; configured = $true; created = $true; disabledBlockers = @($disabledBlockers); blockers = @($stubbornBlockers); profiles = $profilesInfo.profiles; message = (Bi "قانون اجازه ساخته شد، اما این قانون‌های مسدودکننده (احتمالاً از Group Policy) خنثی نشدند و ممکن است جلوی اتصال گوشی را بگیرند: $($stubbornBlockers -join '، ')" "The allow rule was created, but these blocker rules (probably from Group Policy) could not be neutralized and may block phones from connecting: $($stubbornBlockers -join ', ')") }
    exit 1
  }

  $note = if (@($disabledBlockers).Count -gt 0) { Bi " قانون مسدودکنندهٔ قدیمی هم خنثی شد: $($disabledBlockers -join '، ')." " The old blocker rule was also neutralized: $($disabledBlockers -join ', ')." } else { '' }
  Write-Result @{ ok = $true; configured = $true; created = $true; disabledBlockers = @($disabledBlockers); profiles = $profilesInfo.profiles; message = (Bi "قانون LAN برای شبکهٔ محلی (همهٔ پروفایل‌ها، فقط LocalSubnet) ساخته شد؛ حالا گوشی روی همان Wi-Fi می‌تواند وصل شود.$note" "The LAN rule for the local network (all profiles, LocalSubnet only) was created; phones on the same Wi-Fi can now connect.$note") }
  exit 0
} catch {
  try { Write-Result @{ ok = $false; configured = $false; message = [string]$_.Exception.Message } } catch { }
  exit 1
}
