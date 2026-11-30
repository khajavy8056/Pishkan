# Pishkan — graphical installer (WinForms).
#
# Launched by windows\PishkanSetup.cmd (double click). The window only draws and
# collects input; every installation step runs in windows/lib/installer.mjs so
# the same code is covered by the automated tests on Linux.
#
# The admin password is written to the child process' stdin and nowhere else:
# it is not in the command line, not in an environment variable and not in a
# temporary file.

param(
  [string]$Root = '',
  [int]$Port = 3000,
  [string]$Theme = '',
  [switch]$SkipChecks
)

$ErrorActionPreference = 'Stop'
# Persian window: make sure dot-sourced helpers (prereq.ps1) and every
# spawned child (windows/lib/*.mjs engine) see Persian output; the GUI renders it.
$env:PISHKAN_LANG = 'fa'
. (Join-Path $PSScriptRoot 'ui.ps1')
. (Join-Path $PSScriptRoot 'prereq.ps1')
Register-PishkanErrorHandler (Get-RepositoryRoot $PSScriptRoot)

$settings = Load-UiSettings
if ($Theme) { Set-PishkanTheme $Theme } else { Set-PishkanTheme $settings.theme }

$RepoRoot = Get-RepositoryRoot (Get-Location).Path
if ($Root) { $RepoRoot = (Resolve-Path $Root).Path }
$Version = Get-PishkanVersion
$script:Installing = $false
$script:Finished = $false
$script:Steps = New-Object System.Collections.ArrayList
$script:LastResult = $null

# ------------------------------------------------------------------ window 

$form = New-Object System.Windows.Forms.Form
$form.Text = "نصب Pishkan $Version"
$form.Width = 1060
$form.Height = 720
$form.MinimumSize = New-Object System.Drawing.Size(1060, 720)
$form.StartPosition = 'CenterScreen'
$form.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
$form.RightToLeftLayout = $true
$form.Font = Get-PishkanFont 10 $false
$form.Tag = 'form'

# ---------------------------------------------------------------- brand bar

$brand = New-PishkanPanel 1040 96 'panel'
$brand.Location = New-Object System.Drawing.Point(0, 0)
$form.Controls.Add($brand)

$logo = New-PishkanPanel 56 56 'accent'
$logo.Location = New-Object System.Drawing.Point(962, 20)
$brand.Controls.Add($logo)
$logoLabel = New-PishkanLabel 'پ' 'accent' 24 $true
$logoLabel.AutoSize = $false
$logoLabel.TextAlign = 'MiddleCenter'
$logoLabel.Dock = 'Fill'
$logo.Controls.Add($logoLabel)

$brandTitle = New-PishkanLabel 'نصب Pishkan روی ویندوز' 'title' 18 $true
$brandTitle.Location = New-Object System.Drawing.Point(560, 20)
$brandTitle.Size = New-Object System.Drawing.Size(390, 34)
$brandTitle.TextAlign = 'MiddleRight'
$brand.Controls.Add($brandTitle)

$brandSub = New-PishkanLabel "نسخه $Version · نصب محلی، پایگاه داده SQLite، بدون اتصال به سامانه اصلی" 'muted' 10 $false
$brandSub.Location = New-Object System.Drawing.Point(360, 56)
$brandSub.Size = New-Object System.Drawing.Size(590, 24)
$brandSub.TextAlign = 'MiddleRight'
$brand.Controls.Add($brandSub)

$themeButton = New-PishkanButton 'تغییر تم' 'ghost' 110 32
$themeButton.Location = New-Object System.Drawing.Point(30, 32)
$brand.Controls.Add($themeButton)

# ----------------------------------------------------------------- sidebar

$sidebar = New-PishkanPanel 300 480 'panel'
$sidebar.Location = New-Object System.Drawing.Point(740, 96)
$form.Controls.Add($sidebar)

$stepsTitle = New-PishkanLabel 'مراحل نصب' 'muted' 10 $true
$stepsTitle.Location = New-Object System.Drawing.Point(24, 18)
$stepsTitle.Size = New-Object System.Drawing.Size(250, 24)
$sidebar.Controls.Add($stepsTitle)

$script:StepLabels = @{}
$stepDefs = @(
  @{ id = 'check'; text = '۱. بررسی سیستم' },
  @{ id = 'env'; text = '۲. تنظیمات محلی' },
  @{ id = 'lan'; text = '۳. دسترسی LAN (اختیاری)' },
  @{ id = 'tunnel'; text = '۴. ابزار انتشار اینترنتی' },
  @{ id = 'deps'; text = '۵. دانلود وابستگی‌ها' },
  @{ id = 'build'; text = '۶. ساخت برنامه' },
  @{ id = 'database'; text = '۷. پایگاه داده و مهاجرت' },
  @{ id = 'admin'; text = '۸. حساب مدیر کل' },
  @{ id = 'start'; text = '۹. راه‌اندازی سرویس' },
  @{ id = 'verify'; text = '۱۰. آزمون نهایی' },
  @{ id = 'tunnelhost'; text = '۱۱. لینک عمومی' }
)
$offset = 52
foreach ($def in $stepDefs) {
  $lbl = New-PishkanLabel ("○  " + $def.text) 'muted' 10 $false
  $lbl.Location = New-Object System.Drawing.Point(24, $offset)
  $lbl.Size = New-Object System.Drawing.Size(250, 26)
  $lbl.TextAlign = 'MiddleRight'
  $sidebar.Controls.Add($lbl)
  $script:StepLabels[$def.id] = $lbl
  $offset += 28
}

$sidebarHint = New-PishkanLabel "پوشه برنامه:`n$RepoRoot" 'muted' 9 $false
$sidebarHint.Location = New-Object System.Drawing.Point(24, 372)
$sidebarHint.Size = New-Object System.Drawing.Size(250, 96)
$sidebarHint.TextAlign = 'TopRight'
$sidebar.Controls.Add($sidebarHint)

# ------------------------------------------------------------ page: config

$pageConfig = New-PishkanPanel 720 480 'card'
$pageConfig.Location = New-Object System.Drawing.Point(20, 108)
$form.Controls.Add($pageConfig)

function New-Field([string]$Label, [int]$Top, $Control) {
  $lbl = New-PishkanLabel $Label 'muted' 9.5 $false
  $lbl.Location = New-Object System.Drawing.Point(400, $Top)
  $lbl.Size = New-Object System.Drawing.Size(280, 22)
  $lbl.TextAlign = 'MiddleRight'
  $pageConfig.Controls.Add($lbl)
  $Control.Location = New-Object System.Drawing.Point(80, ($Top + 24))
  $pageConfig.Controls.Add($Control)
  return $Control
}

$pathBox = New-PishkanTextBox $RepoRoot 600
[void](New-Field 'مسیر نصب (همان پوشه پروژه؛ پوشه داده و تنظیمات داخل آن ساخته می‌شود)' 10 $pathBox)

function Get-ExistingPort([string]$RootPath, [int]$Fallback) {
  $envPath = Join-Path $RootPath '.env.windows.local'
  if (-not (Test-Path $envPath)) { return $Fallback }
  try {
    $content = Get-Content -Raw -Encoding UTF8 -Path $envPath
    if ($content -match '(?im)^\s*PORT\s*=\s*"?([0-9]+)"?\s*$') {
      $candidate = [int]$Matches[1]
      if ($candidate -ge 1024 -and $candidate -le 65535) { return $candidate }
    }
  } catch { }
  return $Fallback
}

$portBox = New-Object System.Windows.Forms.NumericUpDown
$portBox.Minimum = 1024
$portBox.Maximum = 65535
$portBox.Value = Get-ExistingPort $pathBox.Text $Port
$portBox.Width = 140
$portBox.Font = Get-PishkanFont 10 $false
$portBox.Tag = 'input'
[void](New-Field 'پورت برنامه (پیش‌فرض ۳۰۰۰)' 78 $portBox)

function Test-ExistingLanSetting([string]$RootPath) {
  $envPath = Join-Path $RootPath '.env.windows.local'
  if (-not (Test-Path $envPath)) { return $false }
  try {
    $content = Get-Content -Raw -Encoding UTF8 -Path $envPath
    return [bool]($content -match '(?im)^\s*LAN_ACCESS\s*=\s*"?true"?\s*$')
  } catch { return $false }
}

function Test-ExistingTunnelSetting([string]$RootPath) {
  $envPath = Join-Path $RootPath '.env.windows.local'
  if (-not (Test-Path $envPath)) { return $false }
  try {
    $content = Get-Content -Raw -Encoding UTF8 -Path $envPath
    return [bool]($content -match '(?im)^\s*TUNNEL_ENABLED\s*=\s*\"?true\"?\s*$')
  } catch { return $false }
}

$lanAccessCheckBox = New-Object System.Windows.Forms.CheckBox
$lanAccessCheckBox.Text = 'دسترسی موبایل در Wi‑Fi (اختیاری؛ فقط Private/LocalSubnet؛ نیازمند Administrator؛ پیش‌فرض خاموش)'
$lanAccessCheckBox.Location = New-Object System.Drawing.Point(80, 134)
$lanAccessCheckBox.Size = New-Object System.Drawing.Size(600, 38)
$lanAccessCheckBox.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
$lanAccessCheckBox.TextAlign = 'MiddleRight'
$lanAccessCheckBox.Checked = Test-ExistingLanSetting $pathBox.Text
$lanAccessCheckBox.Tag = 'input'
$pageConfig.Controls.Add($lanAccessCheckBox)
$script:LanChoiceTouched = $false
$script:UpdatingLanFromPath = $false
$script:PortChoiceTouched = $false
$script:UpdatingPortFromPath = $false
$lanAccessCheckBox.Add_CheckedChanged({ if (-not $script:UpdatingLanFromPath) { $script:LanChoiceTouched = $true } })
$portBox.Add_ValueChanged({ if (-not $script:UpdatingPortFromPath) { $script:PortChoiceTouched = $true } })
$pathBox.Add_TextChanged({
  if (-not $script:LanChoiceTouched) {
    $script:UpdatingLanFromPath = $true
    $lanAccessCheckBox.Checked = Test-ExistingLanSetting $pathBox.Text
    $script:UpdatingLanFromPath = $false
  }
  if (-not $script:PortChoiceTouched) {
    $script:UpdatingPortFromPath = $true
    $portBox.Value = Get-ExistingPort $pathBox.Text $Port
    $script:UpdatingPortFromPath = $false
  }
})

$nameBox = New-PishkanTextBox 'مدیر کل محلی' 600
[void](New-Field 'نام و نام خانوادگی مدیر کل' 176 $nameBox)

$userBox = New-PishkanTextBox 'admin' 600
[void](New-Field 'نام کاربری مدیر کل (حروف انگلیسی، رقم، نقطه، خط تیره)' 228 $userBox)

$passBox = New-PishkanTextBox '' 600 -Password
[void](New-Field 'رمز عبور (حداقل ۱۰ کاراکتر، ترکیب حرف و رقم)' 280 $passBox)

$pass2Box = New-PishkanTextBox '' 600 -Password
[void](New-Field 'تکرار رمز عبور' 332 $pass2Box)

# Public tunnel (Microsoft Dev Tunnels). Sits under the LAN checkbox because the
# two answer the same question — "who can reach this?" — and an operator needs
# to see both at once to pick the right one: LAN for the same Wi-Fi, tunnel for
# a customer somewhere else.
$tunnelCheckBox = New-Object System.Windows.Forms.CheckBox
$tunnelCheckBox.Text = 'انتشار روی اینترنت برای نمایش (لینک امن مایکروسافت؛ نیازمند ورود با حساب مایکروسافت یا گیت‌هاب)'
$tunnelCheckBox.Location = New-Object System.Drawing.Point(80, 390)
$tunnelCheckBox.Size = New-Object System.Drawing.Size(600, 38)
$tunnelCheckBox.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
$tunnelCheckBox.TextAlign = 'MiddleRight'
$tunnelCheckBox.Tag = 'input'
$tunnelCheckBox.Checked = Test-ExistingTunnelSetting $pathBox.Text
$pageConfig.Controls.Add($tunnelCheckBox)
$script:TunnelChoiceTouched = $false
$tunnelCheckBox.Add_CheckedChanged({ if (-not $script:UpdatingTunnelFromPath) { $script:TunnelChoiceTouched = $true } })

$cleanInstallCheckBox = New-Object System.Windows.Forms.CheckBox
$cleanInstallCheckBox.Text = 'نصب تمیز: انتقال داده‌ها و تنظیمات نصب قبلی و شروع از صفر'
$cleanInstallCheckBox.Location = New-Object System.Drawing.Point(80, 434)
$cleanInstallCheckBox.Size = New-Object System.Drawing.Size(600, 26)
$cleanInstallCheckBox.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
$cleanInstallCheckBox.TextAlign = 'MiddleRight'
$cleanInstallCheckBox.Tag = 'input'
$pageConfig.Controls.Add($cleanInstallCheckBox)

$checkButton = New-PishkanButton 'بررسی سیستم' 'ghost' 150 38
$checkButton.Location = New-Object System.Drawing.Point(520, 424)
$pageConfig.Controls.Add($checkButton)

$nodeButton = New-PishkanButton 'نصب Node.js' 'ghost' 150 38
$nodeButton.Location = New-Object System.Drawing.Point(660, 424)
$nodeButton.Visible = $false
$pageConfig.Controls.Add($nodeButton)

$startButton = New-PishkanButton 'شروع نصب' 'accent' 190 40
$startButton.Location = New-Object System.Drawing.Point(310, 424)
$pageConfig.Controls.Add($startButton)

$configStatus = New-PishkanLabel 'برای شروع، مسیر و اطلاعات مدیر کل را بررسی کنید.' 'muted' 9.5 $false
$configStatus.Location = New-Object System.Drawing.Point(60, 424)
$configStatus.Size = New-Object System.Drawing.Size(230, 40)
$configStatus.TextAlign = 'MiddleRight'
$pageConfig.Controls.Add($configStatus)

# ---------------------------------------------------------- page: progress

$pageProgress = New-PishkanPanel 720 480 'card'
$pageProgress.Location = New-Object System.Drawing.Point(20, 108)
$pageProgress.Visible = $false
$form.Controls.Add($pageProgress)

$progressTitle = New-PishkanLabel 'در حال نصب…' 'title' 14 $true
$progressTitle.Location = New-Object System.Drawing.Point(60, 18)
$progressTitle.Size = New-Object System.Drawing.Size(620, 30)
$progressTitle.TextAlign = 'MiddleRight'
$pageProgress.Controls.Add($progressTitle)

$progressBar = New-PishkanProgress
$progressBar.Location = New-Object System.Drawing.Point(60, 58)
$progressBar.Width = 620
$pageProgress.Controls.Add($progressBar)

$progressDetail = New-PishkanLabel '' 'muted' 9.5 $false
$progressDetail.Location = New-Object System.Drawing.Point(60, 78)
$progressDetail.Size = New-Object System.Drawing.Size(620, 24)
$progressDetail.TextAlign = 'MiddleRight'
$pageProgress.Controls.Add($progressDetail)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.ScrollBars = 'Vertical'
$logBox.WordWrap = $false
$logBox.Location = New-Object System.Drawing.Point(60, 108)
$logBox.Size = New-Object System.Drawing.Size(620, 300)
$logBox.Font = New-Object System.Drawing.Font('Consolas', 9)
$logBox.Tag = 'log'
$pageProgress.Controls.Add($logBox)

$detailButton = New-PishkanButton 'نمایش/پنهان جزئیات فنی' 'ghost' 190 32
$detailButton.Location = New-Object System.Drawing.Point(490, 418)
$pageProgress.Controls.Add($detailButton)

# ------------------------------------------------------------ page: finish

$pageFinish = New-PishkanPanel 720 480 'card'
$pageFinish.Location = New-Object System.Drawing.Point(20, 108)
$pageFinish.Visible = $false
$form.Controls.Add($pageFinish)

$finishTitle = New-PishkanLabel 'نصب کامل شد' 'title' 16 $true
$finishTitle.Location = New-Object System.Drawing.Point(60, 20)
$finishTitle.Size = New-Object System.Drawing.Size(620, 34)
$finishTitle.TextAlign = 'MiddleRight'
$pageFinish.Controls.Add($finishTitle)

$finishSummary = New-PishkanLabel '' 'text' 10 $false
$finishSummary.Location = New-Object System.Drawing.Point(60, 64)
$finishSummary.Size = New-Object System.Drawing.Size(620, 200)
$finishSummary.TextAlign = 'TopRight'
$pageFinish.Controls.Add($finishSummary)

$openButton = New-PishkanButton 'باز کردن Pishkan' 'accent' 190 40
$openButton.Location = New-Object System.Drawing.Point(490, 400)
$pageFinish.Controls.Add($openButton)

$dataButton = New-PishkanButton 'پوشه داده' 'ghost' 150 40
$dataButton.Location = New-Object System.Drawing.Point(330, 400)
$pageFinish.Controls.Add($dataButton)

$closeButton = New-PishkanButton 'بستن' 'ghost' 120 40
$closeButton.Location = New-Object System.Drawing.Point(200, 400)
$pageFinish.Controls.Add($closeButton)

# ------------------------------------------------------------ bottom status

$footer = New-PishkanPanel 1040 44 'form'
$footer.Location = New-Object System.Drawing.Point(0, 596)
$form.Controls.Add($footer)

$footerText = New-PishkanLabel 'Pishkan — سامانه خدمات؛ نصب محلی برای آزمون. داده‌های واقعی وارد نکنید.' 'muted' 9 $false
$footerText.Location = New-Object System.Drawing.Point(20, 10)
$footerText.Size = New-Object System.Drawing.Size(700, 24)
$footerText.TextAlign = 'MiddleRight'
$footer.Controls.Add($footerText)

# ------------------------------------------------------------------ helpers

function Update-StepLabel([string]$Id, [string]$Status, [string]$Text) {
  if (-not $script:StepLabels.ContainsKey($Id)) { return }
  $label = $script:StepLabels[$Id]
  $prefix = '○'
  $role = 'muted'
  if ($Status -eq 'running') { $prefix = '◐'; $role = 'warn' }
  if ($Status -eq 'ok') { $prefix = '●'; $role = 'ok' }
  if ($Status -eq 'warn') { $prefix = '!'; $role = 'warn' }
  if ($Status -eq 'fail') { $prefix = '✕'; $role = 'danger' }
  if ($Status -eq 'skip') { $prefix = '–'; $role = 'muted' }
  $label.Text = "$prefix  $Text"
  $label.Tag = $role
  $label.ForeColor = Get-PishkanColor $role
}

function Append-Log([string]$Text) {
  $stamp = (Get-Date).ToString('HH:mm:ss')
  $logBox.AppendText("[$stamp] $Text`r`n")
}

function Set-Footer([string]$Text, [string]$Role = 'muted') {
  $footerText.Text = $Text
  $footerText.ForeColor = Get-PishkanColor $role
}

function Show-Page([string]$Name) {
  $pageConfig.Visible = ($Name -eq 'config')
  $pageProgress.Visible = ($Name -eq 'progress')
  $pageFinish.Visible = ($Name -eq 'finish')
}

function Test-FormInput {
  if (-not (Test-Path $pathBox.Text)) {
    Show-PishkanMessage 'مسیر نامعتبر' 'پوشه نصب پیدا نشد. مسیر پروژه Pishkan را انتخاب کنید.' 'warning'
    return $false
  }
  if (-not (Test-Path (Join-Path $pathBox.Text 'package.json'))) {
    Show-PishkanMessage 'مسیر نامعتبر' 'در این مسیر فایل package.json پیدا نشد؛ پوشه پروژه Pishkan را انتخاب کنید.' 'warning'
    return $false
  }
  if ($userBox.Text.Trim() -notmatch '^[a-zA-Z0-9._-]{3,60}$') {
    Show-PishkanMessage 'نام کاربری نامعتبر' 'نام کاربری باید ۳ تا ۶۰ کاراکتر و شامل حروف انگلیسی، رقم، نقطه، زیرخط یا خط تیره باشد.' 'warning'
    return $false
  }
  if ($nameBox.Text.Trim().Length -lt 3) {
    Show-PishkanMessage 'نام نامعتبر' 'نام و نام خانوادگی مدیر کل را کامل وارد کنید.' 'warning'
    return $false
  }
  if ($passBox.Text.Length -lt 10) {
    Show-PishkanMessage 'رمز عبور کوتاه' 'رمز عبور باید حداقل ۱۰ کاراکتر باشد.' 'warning'
    return $false
  }
  if (($passBox.Text -notmatch '[A-Za-z\u0600-\u06FF]') -or ($passBox.Text -notmatch '\d')) {
    Show-PishkanMessage 'رمز عبور ضعیف' 'رمز عبور باید ترکیبی از حرف و رقم باشد.' 'warning'
    return $false
  }
  if ($passBox.Text -ne $pass2Box.Text) {
    Show-PishkanMessage 'رمز عبور یکسان نیست' 'رمز عبور و تکرار آن یکسان نیستند.' 'warning'
    return $false
  }
  return $true
}

# Some Windows machines run Windows PowerShell 5.1 on .NET Framework 4.5–4.7.1.
# There, ProcessStartInfo has no StandardInputEncoding property and assigning it
# throws "The property 'StandardInputEncoding' cannot be found on this object" —
# which is exactly what happened on a real machine. Only touch the properties the
# framework actually provides, and always send input as UTF-8 *bytes* (below) so
# no encoding property is needed at all.
function Set-ProcessStartInfoEncoding($Info) {
  $encoding = New-Object System.Text.UTF8Encoding($false)
  if ($Info.PSObject.Properties.Match('StandardOutputEncoding').Count -gt 0) {
    try { $Info.StandardOutputEncoding = $encoding } catch { }
  }
  if ($Info.PSObject.Properties.Match('StandardErrorEncoding').Count -gt 0) {
    try { $Info.StandardErrorEncoding = $encoding } catch { }
  }
  if ($Info.PSObject.Properties.Match('StandardInputEncoding').Count -gt 0) {
    try { $Info.StandardInputEncoding = $encoding } catch { }
  }
  return $Info
}

function Start-BackgroundProcess([string]$FileName, [string]$Arguments, [string]$WorkingDirectory) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $FileName
  $info.Arguments = $Arguments
  $info.WorkingDirectory = $WorkingDirectory
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info = Set-ProcessStartInfoEncoding $info
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $info
  [void]$process.Start()
  return $process
}

# UTF-8 without BOM, written straight to the stream: works on every .NET version
# and keeps Persian text (admin full name) intact. The single JSON line must not
# carry a BOM or the parser on the Node side would reject it.
function Send-ProcessInput([System.Diagnostics.Process]$Process, [string]$Text) {
  $encoding = New-Object System.Text.UTF8Encoding($false)
  $bytes = $encoding.GetBytes($Text + "`n")
  $stream = $Process.StandardInput.BaseStream
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
  $Process.StandardInput.Close()
}

# ------------------------------------------------------------- prerequisites

<#
Node.js is the only prerequisite the installer cannot ship inside the package
(the installer itself runs on Node). So the window installs it: no "press the
button first" dead end, no manual download from nodejs.org. One UAC prompt is
expected for the machine-wide MSI; everything else runs unprivileged.
#>
function Ensure-NodeReady([switch]$Quiet) {
  $node = Get-NodeCommand
  if ($node) {
    $version = ''
    try { $version = (& $node -p "process.versions.node" 2>$null) } catch { $version = '' }
    if (Test-NodeVersion $version) { return $true }
  }

  Append-Log (Get-NodeInstallSummary)
  if (-not $Quiet) {
    Set-Footer 'Node.js آماده نیست — نصب خودکار آغاز شد؛ این کار چند دقیقه طول می‌کشد…' 'warn'
    $startButton.Enabled = $false
    $checkButton.Enabled = $false
    $nodeButton.Visible = $false
    [System.Windows.Forms.Cursor]::Current = [System.Windows.Forms.Cursors]::WaitCursor
    [System.Windows.Forms.Application]::DoEvents()
  }
  try {
    $result = Ensure-NodeRuntime
  } catch {
    $result = @{ ok = $false; message = ('نصب Node.js با خطا متوقف شد: ' + $_.Exception.Message); version = '' }
  } finally {
    if (-not $Quiet) { [System.Windows.Forms.Cursor]::Current = [System.Windows.Forms.Cursors]::Default }
  }
  foreach ($line in ($result.message -split "`n")) {
    if ($line.Trim()) { Append-Log $line }
  }

  $node = Get-NodeCommand
  if ($result.ok -and $node) {
    Append-Log ("Node.js {0} آماده است: {1}" -f $result.version, $node)
    if (-not $Quiet) {
      $startButton.Enabled = $true
      $checkButton.Enabled = $true
      Set-Footer ("Node.js {0} نصب شد · اکنون «بررسی سیستم» را بزنید." -f $result.version) 'ok'
    }
    return $true
  }

  if (-not $Quiet) {
    $startButton.Enabled = $true
    $checkButton.Enabled = $true
    Set-Footer 'نصب خودکار Node.js ناموفق بود' 'danger'
    Show-PishkanMessage 'نصب Node.js ناموفق بود' (
      ($result.message + "`n`n") +
      'راه‌های جایگزین:' + "`n" +
      '  1) نصب Node.js 22 LTS از https://nodejs.org/en/download' + "`n" +
      '  2) اجرای نصب متنی: PishkanSetup.cmd /console' + "`n`n" +
      'گزارش کامل در .data\windows-gui-error.log') 'error'
  }
  return $false
}

# --------------------------------------------------------------- system check

function Invoke-SystemCheck {
  # Prerequisites first: if the runtime is missing it is installed right here,
  # and the check continues on the freshly installed Node.js.
  if (-not (Ensure-NodeReady)) {
    Show-PishkanMessage 'پیش‌نیاز نصب نشد' 'نصب خودکار Node.js کامل نشد؛ بدون آن اجرای Pishkan ممکن نیست. راه‌های جایگزین در گزارش پنجره آمده است.' 'error'
    return $false
  }
  $nodeCommand = Get-NodeCommand
  $node = Get-Command $nodeCommand -ErrorAction SilentlyContinue
  if (-not $node -and $nodeCommand) { $node = [pscustomobject]@{ Source = $nodeCommand } }
  if (-not $node) {
    Show-PishkanMessage 'Node.js پیدا نشد' 'Node.js در PATH و در مسیرهای استاندارد پیدا نشد. ویندوز را دوباره راه‌اندازی کنید یا Node.js را دستی نصب کنید.' 'error'
    return $false
  }
  $process = Start-BackgroundProcess $node.Source ("`"" + (Join-Path $RepoRoot 'windows\lib\syscheck.mjs') + "`" --root `"" + $pathBox.Text + "`" --port " + $portBox.Value) $RepoRoot
  $process.StandardInput.Close()
  $output = $process.StandardOutput.ReadToEnd()
  $process.WaitForExit(60000) | Out-Null
  $line = ($output -split "`n" | Where-Object { $_ -like 'RESULT_JSON:*' } | Select-Object -First 1)
  if (-not $line) {
    Show-PishkanMessage 'بررسی سیستم' 'خروجی بررسی سیستم خوانده نشد.' 'error'
    return $false
  }
  $report = ($line.Substring(12) | ConvertFrom-Json)
  $problems = @()
  foreach ($item in $report.items) {
    Append-Log ("{0} — {1}" -f $item.title, $item.detail)
    if ($item.status -eq 'fail') { $problems += ("{0}: {1} {2}" -f $item.title, $item.detail, $item.remediation) }
  }
  if ($problems.Count -gt 0) {
    Show-PishkanMessage 'بررسی سیستم' (($problems -join "`n`n") + "`n`nتا رفع این موارد، نصب ادامه پیدا نمی‌کند.") 'error'
    return $false
  }
  $configStatus.Text = "بررسی سیستم موفق بود.`nNode $($report.node) · فضای آزاد $($report.freeMb) MB"
  $configStatus.Tag = 'ok'
  $configStatus.ForeColor = Get-PishkanColor 'ok'
  Update-StepLabel 'check' 'ok' '۱. بررسی سیستم'
  return $true
}

# ----------------------------------------------------------------- installation

function Start-Installation {
  if (-not (Test-FormInput)) { return }
  $stopAnswer = [System.Windows.Forms.MessageBox]::Show('برای نصب، سرویس‌های شناسایی‌شدهٔ Pishkan در این رایانه، حتی در پوشه‌های دیگر، با خاموشی نرم متوقف می‌شوند. فایل‌ها و پایگاه دادهٔ آن نصب‌ها جابه‌جا نمی‌شود. ادامه می‌دهید؟', 'توقف سرویس‌های قبلی', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
  if ($stopAnswer -ne [System.Windows.Forms.DialogResult]::Yes) { return }
  if ($cleanInstallCheckBox.Checked) {
    $cleanAnswer = [System.Windows.Forms.MessageBox]::Show('«نصب تمیز» انتخاب شده است: پایگاه داده، مدارک، پشتیبان‌ها و تنظیمات محلی این مسیر به پوشه قرنطینه منتقل می‌شوند و نصب از صفر آغاز می‌شود. مسیرهای سفارشی خارج از .data دست‌نخورده می‌مانند. ادامه می‌دهید؟', 'تأیید نصب تمیز', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
    if ($cleanAnswer -ne [System.Windows.Forms.DialogResult]::Yes) { return }
  }
  if (-not (Ensure-NodeReady)) {
    Show-PishkanMessage 'Node.js لازم است' 'نصب خودکار Node.js انجام نشد. نصب متنی را امتحان کنید: PishkanSetup.cmd /console' 'error'
    return
  }
  $nodeCommand = Get-NodeCommand
  if (-not $nodeCommand) {
    Show-PishkanMessage 'Node.js لازم است' 'Node.js نصب شد ولی در این نشست پیدا نمی‌شود؛ پنجره را ببندید و دوباره باز کنید.' 'error'
    return
  }

  $script:Installing = $true
  Show-Page 'progress'
  $startButton.Enabled = $false
  $checkButton.Enabled = $false
  $progressBar.Value = 0
  $progressTitle.Text = 'در حال نصب…'
  $logBox.Clear()
  Append-Log "نصب در مسیر $($pathBox.Text) آغاز شد"

  $job = @{
    port = [int]$portBox.Value
    lanAccess = [bool]$lanAccessCheckBox.Checked
    cleanInstall = [bool]$cleanInstallCheckBox.Checked
    admin = @{
      fullName = $nameBox.Text.Trim()
      username = $userBox.Text.Trim()
      password = $passBox.Text
    }
  } | ConvertTo-Json -Depth 4 -Compress

  $installer = Join-Path $RepoRoot 'windows\lib\installer.mjs'
  $process = Start-BackgroundProcess $nodeCommand ("`"" + $installer + "`" --root `"" + $pathBox.Text + "`" --json-lines --job-stdin") $pathBox.Text
  Send-ProcessInput $process $job
  $passBox.Text = ''
  $pass2Box.Text = ''

  $pending = $process.StandardOutput.ReadLineAsync()
  while ($true) {
    if ($null -eq $pending) { break }
    if ($pending.IsCompleted) {
      $line = $null
      try { $line = $pending.Result } catch { $line = $null }
      if ($null -eq $line) { break }
      Handle-InstallerLine $line
      $pending = $process.StandardOutput.ReadLineAsync()
    } else {
      [System.Windows.Forms.Application]::DoEvents()
      Start-Sleep -Milliseconds 60
    }
  }
  $waitDeadline = (Get-Date).AddSeconds(20)
  while (-not $process.HasExited -and (Get-Date) -lt $waitDeadline) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 60
  }
  $stderr = ''
  try { $stderr = $process.StandardError.ReadToEnd() } catch { }
  if ($stderr) { Append-Log ("stderr: " + $stderr.Trim()) }

  $script:Installing = $false
  Show-InstallResult ($process.ExitCode -eq 0)
}

function Handle-InstallerLine([string]$Line) {
  if (-not $Line.Trim()) { return }
  $event = $null
  try { $event = $Line | ConvertFrom-Json } catch { Append-Log $Line; return }
  if ($event.type -eq 'step') {
    $progressBar.Value = [int][Math]::Min([double]100, [Math]::Max([double]0, [double]$event.progress))
    $progressTitle.Text = $event.title
    $progressDetail.Text = $event.message
    Update-StepLabel $event.id $event.status $event.title
    if ($event.status -ne 'running') { Append-Log ("{0} — {1}" -f $event.title, $event.message) }
    Set-Footer $event.message 'muted'
  } elseif ($event.type -eq 'log') {
    Append-Log $event.message
  } elseif ($event.type -eq 'retry') {
    Append-Log ("تلاش دوباره {0}/{1} تا {2} ثانیه دیگر" -f $event.attempt, $event.attempts, ([int]$event.waitMs / 1000))
  } elseif ($event.type -eq 'result') {
    $script:LastResult = $event
  }
}

function Show-InstallResult([bool]$Ok) {
  if (-not $Ok) {
    Show-Page 'progress'
    $progressTitle.Text = 'نصب کامل نشد'
    $progressTitle.Tag = 'danger'
    $progressTitle.ForeColor = Get-PishkanColor 'danger'
    $progressDetail.Text = 'دلیل خطا در گزارش خطا ثبت شد؛ هیچ بخشی از نصب موفق اعلام نمی‌شود.'
    $detailButton.Enabled = $true
    Set-Footer 'نصب ناموفق بود — گزارش خطا را ببینید' 'danger'
    $script:Finished = $true
    Show-PishkanMessage 'نصب ناموفق بود' ("نصب کامل نشد.`n`n" + (Get-ErrorMessage) + "`n`nپرونده گزارش: " + (Join-Path $pathBox.Text '.data\install-error.json')) 'error'
    return
  }
  Show-Page 'finish'
  $script:Finished = $true
  $url = "http://127.0.0.1:$($portBox.Value)"
  $report = $script:LastResult.report
  if ($report -and $report.url) { $url = $report.url }
  $lanSummary = 'دسترسی موبایل خاموش است؛ برنامه فقط روی همین رایانه قابل دسترسی است.'
  if ($report -and $report.lanAccess) {
    $mobileUrls = @($report.mobileUrls | Where-Object { $_ })
    if ($mobileUrls.Count -gt 0) {
      $lanSummary = "LAN فعال است (فقط شبکه Private و Subnet محلی):`n" + ($mobileUrls -join "`n")
    } else {
      $lanSummary = 'LAN با فایروال محدود فعال است؛ به Wi‑Fi با نمایه Private وصل شوید و آدرس را در Pishkan Manager ببینید.'
    }
    if ($report.firewallWarning) { $lanSummary += "`nتوجه: $($report.firewallWarning)" }
  }
  # The public link, when one was created. It goes above the LAN block because
  # it is the one thing the operator must copy and send to the customer; the
  # local addresses are for their own use.
  $tunnelSummary = ''
  if ($report -and $report.tunnel -and $report.tunnel.publicUrl) {
    $tunnelSummary = "لینک عمومی (برای کارفرما — از هر جایی باز می‌شود):`n" + $report.tunnel.publicUrl + "`n" +
      "(بار اول ممکن است صفحهٔ هشدار مایکروسافت نمایش داده شود؛ یک بار تأیید کافی است.)`n`n"
  } elseif ([bool]$tunnelCheckBox.Checked) {
    $tunnelSummary = "انتشار اینترنتی فعال نشد؛ بقیهٔ نصب سالم است.`n" +
      "برای ساخت لینک، از «Pishkan Manager» دکمهٔ «لینک عمومی» را بزنید.`n`n"
  }
  $finishSummary.Text = ("نصب با موفقیت انجام شد.`n`n" + $tunnelSummary +
    "آدرس همین رایانه: $url`n" + $lanSummary + "`n`n" +
    "نام کاربری مدیر کل: $($userBox.Text.Trim())`n" +
    "ورود مدیر و کارکنان (فقط از این نشانی): $url/login-admin`n" +
    "ورود مشتریان از همان آدرس اصلی سایت است.`n" +
    "پوشه داده: " + (Join-Path $pathBox.Text '.data') + "`n`n" +
    "برای اتصال دوباره از «Pishkan Manager» استفاده کنید. گزارش نصب در .data\install-report.json ذخیره شد.")
  $finishSummary.Tag = 'text'
  $finishSummary.ForeColor = Get-PishkanColor 'text'
  $script:AppUrl = $url
  if ($report -and $report.tunnel -and $report.tunnel.publicUrl) {
    $script:TunnelUrl = $report.tunnel.publicUrl
  }
  Set-Footer 'نصب با موفقیت پایان یافت' 'ok'
}

function Get-ErrorMessage {
  $file = Join-Path $pathBox.Text '.data\install-error.json'
  if (Test-Path $file) {
    try {
      $errorReport = Get-Content -Raw -Encoding UTF8 -Path $file | ConvertFrom-Json
      return [string]$errorReport.message
    } catch { }
  }
  return 'جزئیات خطا در دسترس نیست.'
}

# ------------------------------------------------------------------ wiring

$themeButton.Add_Click({
  if ($script:ThemeMode -eq 'dark') { Set-PishkanTheme 'light' } else { Set-PishkanTheme 'dark' }
  $settings.theme = $script:ThemeMode
  Save-UiSettings $settings
  Apply-PishkanTheme $form
})

$checkButton.Add_Click({
  try { [void](Invoke-SystemCheck) } catch { Show-PishkanMessage 'خطا در بررسی سیستم' $_.Exception.Message 'error' }
})

$nodeButton.Add_Click({
  $nodeButton.Enabled = $false
  try {
    $ready = Ensure-NodeReady
    if (-not $ready) { $nodeButton.Visible = $true }
  } finally {
    $nodeButton.Enabled = $true
  }
})

$startButton.Add_Click({
  try {
    if (-not $SkipChecks) {
      $ok = Invoke-SystemCheck
      if (-not $ok) { return }
    }
    Start-Installation
  } catch {
    $script:Installing = $false
    Show-PishkanMessage 'خطای نصب‌کننده' $_.Exception.Message 'error'
  }
})

$detailButton.Add_Click({ $logBox.Visible = -not $logBox.Visible })

$openButton.Add_Click({ Start-Process $script:AppUrl })

$dataButton.Add_Click({ Start-Process (Join-Path $pathBox.Text '.data') })

$closeButton.Add_Click({ $form.Close() })

$form.Add_FormClosing({
  param($sender, $event)
  if ($script:Installing) {
    $event.Cancel = $true
    Show-PishkanMessage 'نصب در جریان است' 'تا پایان نصب صبر کنید. بستن پنجره در میانه نصب می‌تواند نصب نیمه‌کاره باقی بگذارد.' 'warning'
  }
})

Apply-PishkanTheme $form
Show-Page 'config'
if (-not $SkipChecks) {
  $form.Add_Shown({
    # Do the work, do not ask: the runtime is installed while the window is
    # already on screen, and the footer explains what is happening.
    if (-not (Ensure-NodeReady)) {
      $nodeButton.Visible = $true
      $startButton.Enabled = $false
      Set-Footer 'Node.js نصب نشد — دکمه «نصب Node.js» را بزنید یا از /console استفاده کنید.' 'warn'
      return
    }
    Set-Footer 'سیستم آماده است — «بررسی سیستم» را بزنید.' 'muted'
  })
}
[void]$form.ShowDialog()
