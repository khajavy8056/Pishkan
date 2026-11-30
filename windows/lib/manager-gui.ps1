# Pishkan — graphical manager (WinForms).
#
# Launched by windows\PishkanManager.cmd and by the Start-menu shortcut.
# Shows the real state of every local service (backend, API, frontend, database,
# file storage), starts/stops/restarts the server, shows logs, opens the data
# folder and creates or restores database backups.
#
# All operations are executed through windows/lib/manager.mjs, so the same
# commands can be run from a terminal and are covered by the automated tests.

param(
  [string]$Root = '',
  [string]$Theme = ''
)

$ErrorActionPreference = 'Stop'
# Persian window: spawned children (windows/lib/*.mjs engine) see Persian output; the GUI renders it.
$env:PISHKAN_LANG = 'fa'
. (Join-Path $PSScriptRoot 'ui.ps1')

$settings = Load-UiSettings
if ($Theme) { Set-PishkanTheme $Theme } else { Set-PishkanTheme $settings.theme }
Register-PishkanErrorHandler (Get-RepositoryRoot $PSScriptRoot)

$RepoRoot = Get-RepositoryRoot (Get-Location).Path
if ($Root) { $RepoRoot = (Resolve-Path $Root).Path }
$Version = Get-PishkanVersion
$script:Busy = $false
$script:Status = $null
$script:AppUrl = ''
$script:Settings = $settings

# ------------------------------------------------------------------ window

$form = New-Object System.Windows.Forms.Form
$form.Text = "مدیریت Pishkan $Version"
$form.Width = 980
$form.Height = 700
$form.MinimumSize = New-Object System.Drawing.Size(980, 700)
$form.StartPosition = 'CenterScreen'
$form.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
$form.RightToLeftLayout = $true
$form.Font = Get-PishkanFont 10 $false
$form.Tag = 'form'

$brand = New-PishkanPanel 960 92 'panel'
$brand.Location = New-Object System.Drawing.Point(0, 0)
$form.Controls.Add($brand)

$logo = New-PishkanPanel 52 52 'accent'
$logo.Location = New-Object System.Drawing.Point(886, 18)
$brand.Controls.Add($logo)
$logoLabel = New-PishkanLabel 'پ' 'accent' 22 $true
$logoLabel.Dock = 'Fill'
$logoLabel.TextAlign = 'MiddleCenter'
$logo.Controls.Add($logoLabel)

$brandTitle = New-PishkanLabel 'مدیریت Pishkan' 'title' 16 $true
$brandTitle.Location = New-Object System.Drawing.Point(540, 14)
$brandTitle.Size = New-Object System.Drawing.Size(330, 30)
$brandTitle.TextAlign = 'MiddleRight'
$brand.Controls.Add($brandTitle)

$brandSub = New-PishkanLabel "نسخه $Version · $RepoRoot" 'muted' 9 $false
$brandSub.Location = New-Object System.Drawing.Point(260, 46)
$brandSub.Size = New-Object System.Drawing.Size(610, 24)
$brandSub.TextAlign = 'MiddleRight'
$brand.Controls.Add($brandSub)

$themeButton = New-PishkanButton 'تغییر تم' 'ghost' 100 30
$themeButton.Location = New-Object System.Drawing.Point(24, 28)
$brand.Controls.Add($themeButton)

$lanButton = New-PishkanButton 'دسترسی موبایل / QR' 'ghost' 160 30
$lanButton.Location = New-Object System.Drawing.Point(132, 28)
$brand.Controls.Add($lanButton)

$tunnelButton = New-PishkanButton 'لینک عمومی / تونل' 'ghost' 150 30
$tunnelButton.Location = New-Object System.Drawing.Point(300, 28)
$brand.Controls.Add($tunnelButton)

# ------------------------------------------------------------- status card

$statusPanel = New-PishkanPanel 620 250 'card'
$statusPanel.Location = New-Object System.Drawing.Point(320, 108)
$form.Controls.Add($statusPanel)

$statusTitle = New-PishkanLabel 'وضعیت سرویس‌ها' 'title' 12 $true
$statusTitle.Location = New-Object System.Drawing.Point(30, 14)
$statusTitle.Size = New-Object System.Drawing.Size(560, 28)
$statusTitle.TextAlign = 'MiddleRight'
$statusPanel.Controls.Add($statusTitle)

$script:ServiceRows = @{}
$rowTop = 52
foreach ($service in @(
  @{ id = 'backend'; title = 'Backend (Node.js)' },
  @{ id = 'api'; title = 'API' },
  @{ id = 'frontend'; title = 'رابط کاربری' },
  @{ id = 'database'; title = 'پایگاه داده' },
  @{ id = 'storage'; title = 'ذخیره‌سازی فایل' }
)) {
  $dot = New-PishkanLabel '●' 'muted' 11 $true
  $dot.Location = New-Object System.Drawing.Point(556, $rowTop)
  $dot.Size = New-Object System.Drawing.Size(24, 24)
  $dot.TextAlign = 'MiddleCenter'
  $statusPanel.Controls.Add($dot)

  $name = New-PishkanLabel $service.title 'text' 9.5 $true
  $name.Location = New-Object System.Drawing.Point(250, $rowTop)
  $name.Size = New-Object System.Drawing.Size(300, 24)
  $name.TextAlign = 'MiddleRight'
  $statusPanel.Controls.Add($name)

  $detail = New-PishkanLabel '—' 'muted' 9 $false
  $detail.Location = New-Object System.Drawing.Point(30, $rowTop)
  $detail.Size = New-Object System.Drawing.Size(215, 24)
  $detail.TextAlign = 'MiddleLeft'
  $statusPanel.Controls.Add($detail)

  $script:ServiceRows[$service.id] = @{ dot = $dot; detail = $detail }
  $rowTop += 34
}

$verdict = New-PishkanLabel 'در حال بررسی…' 'muted' 10 $true
$verdict.Location = New-Object System.Drawing.Point(30, 222)
$verdict.Size = New-Object System.Drawing.Size(560, 24)
$verdict.TextAlign = 'MiddleRight'
$statusPanel.Controls.Add($verdict)

# ---------------------------------------------------------------- actions

# 250 → 256: the update row added below needs the height, and 108+256 still clears
# the info panel at y=366 — the grid is packed to the pixel on purpose.
$actionsPanel = New-PishkanPanel 300 256 'card'
$actionsPanel.Location = New-Object System.Drawing.Point(12, 108)
$form.Controls.Add($actionsPanel)

$actionsTitle = New-PishkanLabel 'عملیات' 'title' 12 $true
$actionsTitle.Location = New-Object System.Drawing.Point(24, 14)
$actionsTitle.Size = New-Object System.Drawing.Size(250, 26)
$actionsTitle.TextAlign = 'MiddleRight'
$actionsPanel.Controls.Add($actionsTitle)

$startButton = New-PishkanButton 'شروع' 'accent' 120 38
$startButton.Location = New-Object System.Drawing.Point(154, 52)
$actionsPanel.Controls.Add($startButton)

$stopButton = New-PishkanButton 'توقف' 'ghost' 120 38
$stopButton.Location = New-Object System.Drawing.Point(24, 52)
$actionsPanel.Controls.Add($stopButton)

$restartButton = New-PishkanButton 'راه‌اندازی دوباره' 'ghost' 120 38
$restartButton.Location = New-Object System.Drawing.Point(154, 98)
$actionsPanel.Controls.Add($restartButton)

$openButton = New-PishkanButton 'باز کردن Pishkan' 'accent' 120 38
$openButton.Location = New-Object System.Drawing.Point(24, 98)
$actionsPanel.Controls.Add($openButton)

$dataButton = New-PishkanButton 'پوشه داده' 'ghost' 120 34
$dataButton.Location = New-Object System.Drawing.Point(154, 146)
$actionsPanel.Controls.Add($dataButton)

$backupButton = New-PishkanButton 'پشتیبان‌گیری' 'ghost' 120 34
$backupButton.Location = New-Object System.Drawing.Point(24, 146)
$actionsPanel.Controls.Add($backupButton)

$restoreButton = New-PishkanButton 'بازیابی' 'ghost' 120 34
$restoreButton.Location = New-Object System.Drawing.Point(154, 186)
$actionsPanel.Controls.Add($restoreButton)

$refreshButton = New-PishkanButton 'به‌روزرسانی وضعیت' 'ghost' 120 34
$refreshButton.Location = New-Object System.Drawing.Point(24, 186)
$actionsPanel.Controls.Add($refreshButton)
# The pair the office was missing: «به‌روزرسانی وضعیت» only re-reads the local
# service. These two talk to the repository — the first is read-only and cheap,
# the second is the one that moves code (and it takes its own backup first).
$versionCheckButton = New-PishkanButton 'بررسی نسخهٔ تازه' 'ghost' 120 32
$versionCheckButton.Location = New-Object System.Drawing.Point(24, 224)
$actionsPanel.Controls.Add($versionCheckButton)

$updateButton = New-PishkanButton 'به‌روزرسانی سامانه' 'accent' 120 32
$updateButton.Location = New-Object System.Drawing.Point(154, 224)
$actionsPanel.Controls.Add($updateButton)

# ------------------------------------------------------------------- logs

$logPanel = New-PishkanPanel 620 268 'card'
$logPanel.Location = New-Object System.Drawing.Point(320, 366)
$form.Controls.Add($logPanel)

$logTitle = New-PishkanLabel 'گزارش زنده سرور' 'title' 12 $true
$logTitle.Location = New-Object System.Drawing.Point(20, 10)
$logTitle.Size = New-Object System.Drawing.Size(400, 26)
$logTitle.TextAlign = 'MiddleRight'
$logPanel.Controls.Add($logTitle)

$autoRefresh = New-Object System.Windows.Forms.CheckBox
$autoRefresh.Text = 'به‌روزرسانی خودکار'
$autoRefresh.Checked = $true
$autoRefresh.AutoSize = $true
$autoRefresh.Location = New-Object System.Drawing.Point(20, 12)
$autoRefresh.Tag = 'text'
$autoRefresh.ForeColor = Get-PishkanColor 'muted'
$logPanel.Controls.Add($autoRefresh)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.ScrollBars = 'Vertical'
$logBox.WordWrap = $false
$logBox.Location = New-Object System.Drawing.Point(20, 44)
$logBox.Size = New-Object System.Drawing.Size(580, 210)
$logBox.Font = New-Object System.Drawing.Font('Consolas', 9)
$logBox.Tag = 'log'
$logPanel.Controls.Add($logBox)

$infoPanel = New-PishkanPanel 300 268 'card'
$infoPanel.Location = New-Object System.Drawing.Point(12, 366)
$form.Controls.Add($infoPanel)

$infoTitle = New-PishkanLabel 'اطلاعات نصب' 'title' 12 $true
$infoTitle.Location = New-Object System.Drawing.Point(20, 10)
$infoTitle.Size = New-Object System.Drawing.Size(250, 26)
$infoTitle.TextAlign = 'MiddleRight'
$infoPanel.Controls.Add($infoTitle)

$infoText = New-PishkanLabel '' 'muted' 9 $false
$infoText.Location = New-Object System.Drawing.Point(20, 44)
$infoText.Size = New-Object System.Drawing.Size(250, 210)
$infoText.TextAlign = 'TopRight'
$infoPanel.Controls.Add($infoText)

$footer = New-PishkanPanel 960 32 'form'
$footer.Location = New-Object System.Drawing.Point(0, 640)
$form.Controls.Add($footer)

$footerText = New-PishkanLabel 'آماده' 'muted' 9 $false
$footerText.Location = New-Object System.Drawing.Point(20, 4)
$footerText.Size = New-Object System.Drawing.Size(920, 24)
$footerText.TextAlign = 'MiddleRight'
$footer.Controls.Add($footerText)

# ------------------------------------------------------------------ helpers

function Set-Footer([string]$Text, [string]$Role = 'muted') {
  $footerText.Text = $Text
  $footerText.ForeColor = Get-PishkanColor $Role
}

function Invoke-Manager([string[]]$Arguments) {
  $node = Get-NodeCommand
  if (-not $node) {
    # The manager itself needs the runtime; install it instead of failing with a
    # raw exception (the .cmd launcher already does this, this is the safety net
    # when the script is started from a shortcut or from another shell).
    if ($script:NodeInstalling) { throw 'Node.js در حال نصب است؛ چند لحظه دیگر دوباره تلاش کنید.' }
    $script:NodeInstalling = $true
    try {
      Set-Footer 'Node.js پیدا نشد — نصب خودکار آغاز شد…' 'warn'
      [System.Windows.Forms.Application]::DoEvents()
      $result = Ensure-NodeRuntime
      $node = Get-NodeCommand
      if (-not $result.ok -or -not $node) { throw ('نصب خودکار Node.js ناموفق بود: ' + $result.message) }
      Set-Footer ("Node.js {0} نصب شد." -f $result.version) 'ok'
    } finally {
      $script:NodeInstalling = $false
    }
  }
  $managerScript = Join-Path $RepoRoot 'windows\lib\manager.mjs'
  # PS 5.1 + $ErrorActionPreference='Stop' turns the first stderr line of a
  # native command into a terminating error; the contract is the RESULT_JSON
  # line on stdout, so stderr must never abort the call.
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $output = & $node $managerScript @Arguments --root $RepoRoot --json 2>&1 }
  finally { $ErrorActionPreference = $previousPreference }
  $line = ($output | Where-Object { "$_" -like 'RESULT_JSON:*' } | Select-Object -Last 1)
  if (-not $line) { return @{ ok = $false; message = ($output -join "`n") } }
  return ("$line".Substring(12) | ConvertFrom-Json)
}

function Set-ManagerProcessEncoding($Info) {
  $encoding = New-Object System.Text.UTF8Encoding($false)
  if ($Info.PSObject.Properties.Match('StandardOutputEncoding').Count -gt 0) {
    try { $Info.StandardOutputEncoding = $encoding } catch { }
  }
  if ($Info.PSObject.Properties.Match('StandardErrorEncoding').Count -gt 0) {
    try { $Info.StandardErrorEncoding = $encoding } catch { }
  }
  return $Info
}

# Same contract as Invoke-Manager, but the window stays alive while a slow
# start/stop runs: a synchronous `& node ...` froze the whole form for up to a
# minute (Windows ghosted it as not responding) and the click looked dead.
function Invoke-ManagerAsync([string[]]$Arguments, [int]$TimeoutSeconds = 20) {
  $node = Get-NodeCommand
  if (-not $node) { return (Invoke-Manager $Arguments) }
  $managerScript = Join-Path $RepoRoot 'windows\lib\manager.mjs'
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $node
  $quoted = @($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' })
  $info.Arguments = '"' + $managerScript + '" ' + ($quoted -join ' ') + ' --root "' + $RepoRoot + '" --json'
  $info.WorkingDirectory = $RepoRoot
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info = Set-ManagerProcessEncoding $info
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $info
  [void]$process.Start()
  $lines = @()
  $pending = $process.StandardOutput.ReadLineAsync()
  while ($true) {
    if ($null -eq $pending) { break }
    if ($pending.IsCompleted) {
      $line = $null
      try { $line = $pending.Result } catch { $line = $null }
      if ($null -eq $line) { break }
      $lines += $line
      $pending = $process.StandardOutput.ReadLineAsync()
    } else {
      [System.Windows.Forms.Application]::DoEvents()
      Start-Sleep -Milliseconds 60
    }
  }
  $waitDeadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while (-not $process.HasExited -and (Get-Date) -lt $waitDeadline) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 60
  }
  $resultLine = ($lines | Where-Object { "$_" -like 'RESULT_JSON:*' } | Select-Object -Last 1)
  if (-not $resultLine) {
    $stderrText = ''
    try { $stderrText = $process.StandardError.ReadToEnd() } catch { }
    return @{ ok = $false; message = (($lines + $stderrText) -join "`n") }
  }
  return ("$resultLine".Substring(12) | ConvertFrom-Json)
}

function Update-Status {
  if ($script:Busy) { return }
  $script:Busy = $true
  try {
    $status = Invoke-Manager @('status')
    $script:Status = $status
    foreach ($id in $script:ServiceRows.Keys) {
      $row = $script:ServiceRows[$id]
      $service = $status.services | Where-Object { $_.id -eq $id } | Select-Object -First 1
      if ($service) {
        $role = 'danger'
        if ($service.ok) { $role = 'ok' }
        $row.dot.ForeColor = Get-PishkanColor $role
        $row.detail.Text = [string]$service.detail
        $row.detail.ForeColor = Get-PishkanColor 'muted'
      }
    }
    if ($status.running) {
      $verdict.Text = "در حال اجرا · پورت $($status.port) · مدت اجرا $([int]($status.uptimeSeconds / 60)) دقیقه"
      $verdict.ForeColor = Get-PishkanColor 'ok'
      $script:AppUrl = [string]$status.url
      $startButton.Enabled = $false
      $stopButton.Enabled = $true
      $restartButton.Enabled = $true
      $openButton.Enabled = $true
    } else {
      $verdict.Text = 'متوقف است'
      $verdict.ForeColor = Get-PishkanColor 'warn'
      $startButton.Enabled = $true
      $stopButton.Enabled = $false
      $restartButton.Enabled = $false
      $openButton.Enabled = $false
    }
    $lanText = 'دسترسی موبایل: خاموش (فقط loopback)'
    if ($status.lanAccess.enabled) {
      $mobileUrls = @($status.lanAccess.mobileUrls | Where-Object { $_ })
      if ($mobileUrls.Count -gt 0) {
        $lanText = "آدرس موبایل (فقط روی همان Wi‑Fi):`n" + ($mobileUrls -join "`n")
      } else {
        $lanText = [string]$status.lanAccess.message
      }
    }
    $infoText.Text = ("پورت: {0}`n{1}`nپایگاه داده: {2}`nپوشه داده: {3}`nفایل تنظیمات: {4}`nگزارش سرور: {5}`nگزارش مدیر: {6}" -f `
      $status.port, $lanText, (Split-Path $status.envFile -Leaf), $status.dataDir, $status.envFile, $status.logFile, $status.managerLogFile)
    if ($autoRefresh.Checked) {
      $log = Invoke-Manager @('logs', '--lines', '40')
      if ($log -and $log.lines) { $logBox.Text = ($log.lines -join "`r`n") }
    }
  } catch {
    Set-Footer ("خطا در خواندن وضعیت: " + $_.Exception.Message) 'danger'
  } finally {
    $script:Busy = $false
  }
}

function Show-LanDialog {
  # Copyable private LAN address + QR. The payload is only the http URL: never a
  # password, session cookie or gateway key.
  $info = Invoke-Manager @('lan')
  $dialog = New-Object System.Windows.Forms.Form
  $dialog.Text = 'دسترسی موبایل در شبکه محلی'
  $dialog.Width = 460
  $dialog.Height = 566
  $dialog.StartPosition = 'CenterParent'
  $dialog.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
  $dialog.RightToLeftLayout = $true
  $dialog.Tag = 'form'

  $note = New-PishkanLabel '' 'muted' 9 $false
  $note.Location = New-Object System.Drawing.Point(16, 12)
  $note.Size = New-Object System.Drawing.Size(410, 58)
  $note.TextAlign = 'TopRight'
  $note.Text = if ($info.enabled) {
    "این آدرس فقط در Wi‑Fi خصوصی (Private) همان شبکه کار می‌کند.`nگوشی و رایانه باید به یک مودم وصل باشند."
  } else {
    [string]$info.message
  }
  $dialog.Controls.Add($note)

  $urlBox = New-Object System.Windows.Forms.TextBox
  $urlBox.Multiline = $true
  $urlBox.ReadOnly = $true
  $urlBox.ScrollBars = 'Vertical'
  $urlBox.Location = New-Object System.Drawing.Point(16, 74)
  $urlBox.Size = New-Object System.Drawing.Size(410, 54)
  $urlBox.Font = New-Object System.Drawing.Font('Consolas', 10)
  $urlBox.Tag = 'log'
  $urls = @($info.urls | Where-Object { $_ })
  $urlBox.Text = ($urls -join "`r`n")
  $dialog.Controls.Add($urlBox)

  $picture = New-Object System.Windows.Forms.PictureBox
  $picture.Location = New-Object System.Drawing.Point(98, 138)
  $picture.Size = New-Object System.Drawing.Size(240, 240)
  $picture.SizeMode = 'Zoom'
  $picture.BackColor = [System.Drawing.Color]::White
  $dialog.Controls.Add($picture)

  if ($urls.Count -gt 0) {
    $first = @($info.qr | Select-Object -First 1)
    if ($first.Count -gt 0 -and $first[0].pngBase64) {
      try {
        $bytes = [System.Convert]::FromBase64String([string]$first[0].pngBase64)
        $stream = New-Object System.IO.MemoryStream (, $bytes)
        $picture.Image = [System.Drawing.Image]::FromStream($stream)
      } catch {
        Set-Footer 'نمایش QR ناموفق بود؛ آدرس متنی را استفاده کنید.' 'warn'
      }
    }
  }

  $copyButton = New-PishkanButton 'کپی آدرس' 'accent' 120 36
  $copyButton.Location = New-Object System.Drawing.Point(16, 392)
  $copyButton.Add_Click({
    $text = [string]$urlBox.Text
    if ($text -and $urls.Count -gt 0) {
      [System.Windows.Forms.Clipboard]::SetText(($urls -join "`r`n"))
      Set-Footer 'آدرس شبکه محلی در حافظه کپی شد.' 'ok'
    }
  })
  $dialog.Controls.Add($copyButton)

  $openButton = New-PishkanButton 'باز کردن در مرورگر' 'ghost' 170 36
  $openButton.Location = New-Object System.Drawing.Point(146, 392)
  $openButton.Enabled = ($urls.Count -gt 0)
  $openButton.Add_Click({ if ($urls.Count -gt 0) { Start-Process ([string]$urls[0]) } })
  $dialog.Controls.Add($openButton)

  $hint = New-PishkanLabel '' 'muted' 8.5 $false
  $hint.Location = New-Object System.Drawing.Point(16, 438)
  $hint.Size = New-Object System.Drawing.Size(410, 34)
  $hint.TextAlign = 'TopRight'
  $hint.Text = 'ورود با نام کاربری و گذرواژه در همه دستگاه‌ها الزامی است. هیچ گذرواژه‌ای داخل QR نیست.'
  $dialog.Controls.Add($hint)

  Apply-PishkanTheme $dialog
  [void]$dialog.ShowDialog($form)
}

function Show-TunnelDialog {
  # Public link dialog: the same shape as the LAN dialog, because an operator
  # has already learned that shape. Two differences: the button toggles the
  # tunnel instead of only displaying an address, and the on/off action can
  # take minutes (sign-in, download, relay connection), so it is run
  # asynchronously with a live status line rather than freezing the window.
  $info = Invoke-Manager @('tunnel')
  $dialog = New-Object System.Windows.Forms.Form
  $dialog.Text = 'لینک عمومی برای نمایش (Microsoft Dev Tunnels)'
  $dialog.Width = 500
  $dialog.Height = 610
  $dialog.StartPosition = 'CenterParent'
  $dialog.RightToLeft = [System.Windows.Forms.RightToLeft]::Yes
  $dialog.RightToLeftLayout = $true
  $dialog.Tag = 'form'

  $note = New-PishkanLabel '' 'muted' 9 $false
  $note.Location = New-Object System.Drawing.Point(16, 12)
  $note.Size = New-Object System.Drawing.Size(450, 66)
  $note.TextAlign = 'TopRight'
  $note.Text = "این لینک از هر جایی (اینترنت موبایل، شهر دیگر) باز می‌شود و به همان سامانهٔ روی این رایانه وصل است.`n`r`nبرای نمایش و آزمایش است، نه بهره‌برداری رسمی: مایکروسافت برای این سرویس تعهد سطح سرویس (SLA) نمی‌دهد."
  $dialog.Controls.Add($note)

  $stateLabel = New-PishkanLabel '' 'muted' 9.5 $true
  $stateLabel.Location = New-Object System.Drawing.Point(16, 84)
  $stateLabel.Size = New-Object System.Drawing.Size(450, 26)
  $stateLabel.TextAlign = 'MiddleRight'
  $stateLabel.Text = if ($info.running) { 'وضعیت: فعال' } elseif ($info.configured) { 'وضعیت: تنظیم شده ولی پروسهٔ تونل اجرا نیست' } else { 'وضعیت: خاموش' }
  $dialog.Controls.Add($stateLabel)

  $urlBox = New-Object System.Windows.Forms.TextBox
  $urlBox.Multiline = $true
  $urlBox.ReadOnly = $true
  $urlBox.ScrollBars = 'Vertical'
  $urlBox.Location = New-Object System.Drawing.Point(16, 116)
  $urlBox.Size = New-Object System.Drawing.Size(450, 52)
  $urlBox.Font = New-Object System.Drawing.Font('Consolas', 9.5)
  $urlBox.Tag = 'log'
  $urlBox.Text = if ($info.running) { [string]$info.publicUrl } else { '' }
  $urlBox.BackColor = [System.Drawing.Color]::White
  $dialog.Controls.Add($urlBox)

  $picture = New-Object System.Windows.Forms.PictureBox
  $picture.Location = New-Object System.Drawing.Point(120, 180)
  $picture.Size = New-Object System.Drawing.Size(240, 240)
  $picture.SizeMode = 'Zoom'
  $picture.BackColor = [System.Drawing.Color]::White
  $dialog.Controls.Add($picture)
  if ($info.running -and @($info.qr).Count -gt 0 -and $info.qr[0].pngBase64) {
    try {
      $bytes = [System.Convert]::FromBase64String([string]$info.qr[0].pngBase64)
      $stream = New-Object System.IO.MemoryStream (, $bytes)
      $picture.Image = [System.Drawing.Image]::FromStream($stream)
    } catch { }
  }

  $hint = New-PishkanLabel '' 'muted' 8.5 $false
  $hint.Location = New-Object System.Drawing.Point(16, 428)
  $hint.Size = New-Object System.Drawing.Size(450, 44)
  $hint.TextAlign = 'TopRight'
  $hint.Text = if ($info.installed) {
    "در گوشی، همین آدرس را در برنامهٔ Pishkan در صفحهٔ «آدرس سامانه» وارد کنید.`n`r`nبار اول در مرورگر ممکن است یک صفحهٔ هشدار ضدفیشینگ مایکروسافت ظاهر شود؛ یک بار تأیید کافی است."
  } else {
    'ابزار مایکروسافت روی این رایانه نصب نشده است. با زدن «فعال‌سازی»، دانلود و نصب خودکار انجام می‌شود و سپس صفحهٔ ورود مایکروسافت باز می‌شود.'
  }
  $dialog.Controls.Add($hint)

  # PS 5.1 has no `if` expression: assign first, then pass the variable.
  $toggleText = 'فعال‌سازی لینک عمومی'
  if ($info.running) { $toggleText = 'خاموش کردن لینک عمومی' }
  $toggleButton = New-PishkanButton $toggleText 'accent' 200 36
  $toggleButton.Location = New-Object System.Drawing.Point(16, 482)
  $dialog.Controls.Add($toggleButton)

  $copyButton = New-PishkanButton 'کپی لینک' 'ghost' 120 36
  $copyButton.Location = New-Object System.Drawing.Point(226, 482)
  $copyButton.Enabled = [bool]($info.running -and $info.publicUrl)
  $copyButton.Add_Click({
    if ($info.running -and $info.publicUrl) {
      [System.Windows.Forms.Clipboard]::SetText([string]$info.publicUrl)
      Set-Footer 'لینک عمومی در حافظه کپی شد.' 'ok'
    }
  })
  $dialog.Controls.Add($copyButton)

  $openButton = New-PishkanButton 'باز کردن در مرورگر' 'ghost' 160 36
  $openButton.Location = New-Object System.Drawing.Point(356, 482)
  $openButton.Enabled = [bool]($info.running -and $info.publicUrl)
  $openButton.Add_Click({ if ($info.running -and $info.publicUrl) { Start-Process ([string]$info.publicUrl) } })
  $dialog.Controls.Add($openButton)

  $progress = New-PishkanLabel '' 'muted' 8.5 $false
  $progress.Location = New-Object System.Drawing.Point(16, 526)
  $progress.Size = New-Object System.Drawing.Size(450, 40)
  $progress.TextAlign = 'TopRight'
  $dialog.Controls.Add($progress)

  $toggleButton.Add_Click({
    if ($script:Busy) { return }
    $turnOn = -not $info.running
    $script:Busy = $true
    $toggleButton.Enabled = $false
    $progress.ForeColor = Get-PishkanColor 'warn'
    $progress.Text = if ($turnOn) {
      'در حال فعال‌سازی… اگر پنجرهٔ ورود مایکروسافت باز شد، همان‌جا وارد شوید. تا پایان کار صبر کنید.'
    } else {
      'در حال خاموش کردن…'
    }
    [System.Windows.Forms.Application]::DoEvents()
    try {
      $toggleArgs = @('tunnel-off')
      if ($turnOn) { $toggleArgs = @('tunnel-on') }
      # Sign-in happens inside this call and a human has to finish it in a
      # browser, so the usual 20-second ceiling would abort a perfectly normal
      # first run. 20 minutes covers a slow download plus typing a password and
      # a possible device-code flow.
      $result = Invoke-ManagerAsync $toggleArgs 1200
      if ($result.ok) {
        $progress.ForeColor = Get-PishkanColor 'ok'
        $progress.Text = [string]$result.message
        if ($result.publicUrl) {
          $urlBox.Text = [string]$result.publicUrl
          if (@($result.qr).Count -gt 0 -and $result.qr[0].pngBase64) {
            try {
              $bytes = [System.Convert]::FromBase64String([string]$result.qr[0].pngBase64)
              $stream = New-Object System.IO.MemoryStream (, $bytes)
              $picture.Image = [System.Drawing.Image]::FromStream($stream)
            } catch { }
          }
          $copyButton.Enabled = $true
          $openButton.Enabled = $true
          $stateLabel.Text = 'وضعیت: فعال'
          $toggleButton.Text = 'خاموش کردن لینک عمومی'
          # The one thing the operator actually needs: the link on the
          # clipboard so it can be pasted straight into WhatsApp.
          try { [System.Windows.Forms.Clipboard]::SetText([string]$result.publicUrl) } catch { }
        } else {
          $stateLabel.Text = 'وضعیت: خاموش'
          $toggleButton.Text = 'فعال‌سازی لینک عمومی'
        }
      } else {
        $progress.ForeColor = Get-PishkanColor 'danger'
        $detail = [string]$result.message
        if ($result.hints) { $detail += "`n" + ($result.hints -join "`n") }
        $progress.Text = $detail
      }
    } catch {
      $progress.ForeColor = Get-PishkanColor 'danger'
      $progress.Text = $_.Exception.Message
    } finally {
      $script:Busy = $false
      $toggleButton.Enabled = $true
      Update-Status
    }
  })

  Apply-PishkanTheme $dialog
  [void]$dialog.ShowDialog($form)
}

function Invoke-Action([string]$Label, [string[]]$Arguments, [string]$SuccessText) {
  if ($script:Busy) { return }
  $script:Busy = $true
  Set-Footer ($Label + ' — کمی صبر کنید…') 'warn'
  [System.Windows.Forms.Application]::DoEvents()
  try {
    $result = Invoke-ManagerAsync $Arguments
    if ($result.ok) {
      Set-Footer $SuccessText 'ok'
    } else {
      Set-Footer ("$Label ناموفق بود: " + $result.message) 'danger'
      Show-PishkanMessage ($Label + ' ناموفق بود') ([string]$result.message) 'error' $form
    }
  } catch {
    Set-Footer ($Label + ' با خطا مواجه شد') 'danger'
    Show-PishkanMessage ($Label + ' با خطا مواجه شد') $_.Exception.Message 'error' $form
  } finally {
    $script:Busy = $false
    Update-Status
  }
}

# ------------------------------------------------------------------ wiring

$themeButton.Add_Click({
  if ($script:Settings.theme -eq 'dark') { Set-PishkanTheme 'light' } else { Set-PishkanTheme 'dark' }
  $script:Settings.theme = $script:ThemeMode
  Save-UiSettings $script:Settings
  Apply-PishkanTheme $form
  $autoRefresh.ForeColor = Get-PishkanColor 'muted'
})

$startButton.Add_Click({ Invoke-Action 'شروع سرویس' @('start') 'سرویس راه‌اندازی شد.' })
$stopButton.Add_Click({ Invoke-Action 'توقف سرویس' @('stop') 'سرویس متوقف شد.' })
$restartButton.Add_Click({ Invoke-Action 'راه‌اندازی دوباره' @('restart') 'سرویس دوباره راه‌اندازی شد.' })
$refreshButton.Add_Click({ Update-Status })
$openButton.Add_Click({ if ($script:AppUrl) { Start-Process $script:AppUrl } })
$lanButton.Add_Click({ Show-LanDialog })
$tunnelButton.Add_Click({ Show-TunnelDialog })
$dataButton.Add_Click({ [void](Invoke-Manager @('open-data')) })

$versionCheckButton.Add_Click({
  if ($script:Busy) { return }
  $script:Busy = $true
  Set-Footer 'در حال بررسی نسخهٔ تازه در مخزن…' 'warn'
  [System.Windows.Forms.Application]::DoEvents()
  try {
    $info = Invoke-Manager @('update-check')
    if (@($info.problems).Count -gt 0) { Set-Footer ([string]$info.problems[0]) 'warn'; return }
    if ($info.available) {
      Set-Footer ('نسخهٔ تازه موجود است — ' + [string]$info.current.version + ' → ' + [string]$info.target.branch) 'ok'
    } else {
      Set-Footer ('همین نسخه تازه‌ترین است (' + [string]$info.current.version + ').') 'ok'
    }
  } catch {
    Set-Footer ('بررسی نسخه ممکن نشد: ' + $_.Exception.Message) 'error'
  } finally {
    $script:Busy = $false
  }
})

$updateButton.Add_Click({
  if ($script:Busy) { return }
  # Checked here rather than trusted from the footer: a minute has usually
  # passed since the last look, and the backup-before-move promise depends on
  # the tree still being clean when we start.
  $check = Invoke-Manager @('update-check')
  if (@($check.problems).Count -gt 0) {
    Show-PishkanMessage 'به‌روزرسانی انجام نشد' (([string[]]$check.problems) -join [Environment]::NewLine) 'warn'
    return
  }
  if (-not $check.available) {
    Show-PishkanMessage 'به‌روزرسانی' 'همین نسخه، تازه‌ترین commit مخزن است؛ چیزی برای نصب نیست.' 'info'
    return
  }
  $confirm = [System.Windows.Forms.MessageBox]::Show(
    "پیش از هر تغییر، یک پشتیبان کامل از پایگاه داده گرفته می‌شود و اگر سرویس تازه سالم بالا نیاید، خودکار به همین نسخهٔ فعلی باز می‌گردد.`n`n"
    + ('انتقال از ' + [string]$check.current.commit.Substring(0, 8) + ' به ' + [string]$check.target.commit.Substring(0, 8) + ' (شاخهٔ ' + [string]$check.target.branch + ').') + "`n`nادامه می‌دهید؟",
    'تأیید به‌روزرسانی', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
  if ($confirm -ne 'Yes') { return }
  $script:Busy = $true
  Set-Footer 'در حال به‌روزرسانی؛ پنل را نبندید…' 'warn'
  [System.Windows.Forms.Application]::DoEvents()
  try {
    # Up to half an hour: a first npm ci on a modest laptop is slow, and an
    # aborted update is worse than a patient window.
    $result = Invoke-ManagerAsync @('update') 1800
    if ($result.ok) {
      Set-Footer ('نسخهٔ تازه فعال شد — ' + [string]$result.message) 'ok'
      Show-PishkanMessage 'به‌روزرسانی انجام شد' ([string]$result.message) 'info'
    } else {
      Set-Footer ('به‌روزرسانی کامل نشد: ' + [string]$result.message) 'error'
      Show-PishkanMessage 'به‌روزرسانی' ([string]$result.message) 'error'
    }
    Update-Status
  } catch {
    Set-Footer ('به‌روزرسانی ناموفق بود: ' + $_.Exception.Message) 'error'
  } finally {
    $script:Busy = $false
  }
})

$backupButton.Add_Click({
  if ($script:Busy) { return }
  $script:Busy = $true
  Set-Footer 'در حال ساخت پشتیبان…' 'warn'
  [System.Windows.Forms.Application]::DoEvents()
  try {
    $result = Invoke-Manager @('backup')
    if ($result.ok) {
      Set-Footer ("پشتیبان ساخته شد: " + $result.file) 'ok'
      Show-PishkanMessage 'پشتیبان‌گیری' ("پشتیبان ساخته شد:`n" + $result.file) 'info'
    } else {
      Show-PishkanMessage 'پشتیبان‌گیری ناموفق بود' ([string]$result.message) 'error'
    }
  } catch {
    Show-PishkanMessage 'پشتیبان‌گیری ناموفق بود' $_.Exception.Message 'error'
  } finally {
    $script:Busy = $false
  }
})

$restoreButton.Add_Click({
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = 'انتخاب فایل پشتیبان Pishkan'
  $dialog.Filter = 'Pishkan backup (*.sqlite)|*.sqlite|همه فایل‌ها (*.*)|*.*'
  $backupFolder = Join-Path $RepoRoot '.data\backups'
  if (Test-Path $backupFolder) { $dialog.InitialDirectory = $backupFolder }
  if ($dialog.ShowDialog() -ne 'OK') { return }
  $confirm = [System.Windows.Forms.MessageBox]::Show(
    "پایگاه داده فعلی با نسخه پشتیبان جایگزین می‌شود.`nیک نسخه از وضعیت فعلی به‌صورت خودکار نگه داشته می‌شود.`n`nادامه می‌دهید؟",
    'بازیابی پایگاه داده', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
  if ($confirm -ne 'Yes') { return }
  Invoke-Action 'بازیابی' @('restore', '--file', $dialog.FileName) 'پایگاه داده بازیابی شد.'
})

$autoRefresh.Add_CheckedChanged({
  if ($autoRefresh.Checked) { Update-Status }
})

$clock = New-Object System.Windows.Forms.Timer
$clock.Interval = 5000
$clock.Add_Tick({ if ($autoRefresh.Checked) { Update-Status } })

$form.Add_Shown({
  Apply-PishkanTheme $form
  $autoRefresh.ForeColor = Get-PishkanColor 'muted'
  Update-Status
  $clock.Start()
})

$form.Add_FormClosed({ $clock.Stop() })

Apply-PishkanTheme $form
[void]$form.ShowDialog()
