param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Legacy,
  [switch] $Interactive
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted') {
  throw 'Run this installation test on a disposable GitHub-hosted Windows runner.'
}

$setup = (Resolve-Path -LiteralPath $Setup).Path
$legacy = (Resolve-Path -LiteralPath $Legacy).Path
$standardDir = Join-Path $env:ProgramFiles 'Most'
$unexpectedDir = Join-Path $env:ProgramFiles 'Most Override Test'
$profile = Join-Path $env:APPDATA 'tunnel-vpn\profiles.bin'
$startMenu = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Most.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'Most.lnk'
$evidence = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'most-installer-evidence')
$appGuid = '4e282ccd-98f2-54a6-beaf-e7e3a5454c72'
$installKey = "HKLM:\SOFTWARE\$appGuid"
$uninstallKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$appGuid"

function Find-MostRegistration {
  if (Test-Path -LiteralPath $uninstallKey) {
    Get-ItemProperty -LiteralPath $uninstallKey
  }
}

function Invoke-Installer([string] $File, [string] $Arguments = '/S') {
  $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
  if (-not $process.WaitForExit(90000)) { throw "Installer timed out: $File $Arguments" }
  Write-Host ("{0} {1} exited {2}" -f (Split-Path -Leaf $File), $Arguments, $process.ExitCode)
  return $process.ExitCode
}

function Invoke-QuietRemoval([string] $Directory, [string] $Arguments = '/S') {
  $uninstaller = Get-ChildItem -LiteralPath $Directory -Filter 'Uninstall*.exe' -File | Select-Object -First 1
  if (-not $uninstaller) { throw "Uninstaller not found: $Directory" }
  $copy = Join-Path $env:RUNNER_TEMP "Most Uninstall $(New-Guid).exe"
  Copy-Item -LiteralPath $uninstaller.FullName -Destination $copy
  Invoke-Installer $copy "$Arguments _?=$Directory"
}

function Confirm-Installation([string] $Directory) {
  $registered = Find-MostRegistration
  if (!$registered -or (Get-ItemProperty -LiteralPath $installKey).InstallLocation.TrimEnd('\') -ne $Directory -or
    -not (Test-Path -LiteralPath (Join-Path $Directory 'Most.exe') -PathType Leaf)) {
    throw "Expected a single machine installation at $Directory"
  }
}

function Confirm-Profile {
  if ((Get-FileHash -LiteralPath $profile).Hash -ne $profileHash) {
    throw 'Setup changed the existing subscription profile.'
  }
}

function Find-WizardControl($Process, [string] $ClassName, [string] $Text = '') {
  for ($attempt = 0; $attempt -lt 100; $attempt++) {
    $Process.Refresh()
    if ($Process.HasExited) { throw "Wizard exited before showing $ClassName $Text (code $($Process.ExitCode))." }
    $control = [InstallerWizard]::Find($Process.Id, $ClassName, $Text)
    if ($control -ne [IntPtr]::Zero) { return $control }
    Start-Sleep -Milliseconds 300
  }
  Write-Host "Setup PID $($Process.Id) in session $($Process.SessionId), runner session $((Get-Process -Id $PID).SessionId)"
  [InstallerWizard]::Describe($Process.Id) | Write-Host
  throw "Wizard control not found: $ClassName $Text"
}

function Invoke-WizardButton($Process, [string] $Name) {
  $control = Find-WizardControl $Process 'Button' $Name
  [InstallerWizard]::Click($control)
}

function Test-InstallWizard {
  Add-Type -Path (Join-Path $PSScriptRoot 'InstallerWizard.cs')
  $alternate = Join-Path $env:ProgramFiles 'Most Wizard Fixture'
  $wizard = Start-Process -FilePath $setup -PassThru
  $directory = Find-WizardControl $wizard 'Edit'
  if ([InstallerWizard]::Text($directory) -ne $standardDir) { throw 'Unexpected installation folder default.' }
  [InstallerWizard]::SetText($directory, $alternate)

  $startOption = Find-WizardControl $wizard 'Button' 'Create a Start menu shortcut'
  $desktopOption = Find-WizardControl $wizard 'Button' 'Create a desktop shortcut'
  if (![InstallerWizard]::Checked($startOption) -or [InstallerWizard]::Checked($desktopOption)) {
    throw 'The wizard showed incorrect shortcut defaults.'
  }
  [InstallerWizard]::SetChecked($startOption, $false)
  if ((Test-Path -LiteralPath $alternate) -or (Find-MostRegistration)) {
    throw 'Setup wrote an installation before the user clicked Install.'
  }

  Invoke-WizardButton $wizard 'Install'
  $launchOption = Find-WizardControl $wizard 'Button' 'Launch Most'
  if ([InstallerWizard]::Checked($launchOption)) { throw 'Launch must default to off.' }
  [InstallerWizard]::SetChecked($launchOption, $true)
  Invoke-WizardButton $wizard 'Finish'
  if (!$wizard.WaitForExit(30000) -or $wizard.ExitCode -ne 0) { throw 'Wizard did not finish.' }
  Confirm-Installation $alternate
  if ((Test-Path -LiteralPath $startMenu) -or (Test-Path -LiteralPath $desktop)) {
    throw 'Setup created an unchecked shortcut.'
  }
  $appPath = Join-Path $alternate 'Most.exe'
  $app = $null
  for ($attempt = 0; $attempt -lt 60 -and !$app; $attempt++) {
    $app = Get-Process -Name Most -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $appPath -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (!$app) { Start-Sleep -Milliseconds 500 }
  }
  if (!$app) { throw 'Most did not open after Finish with the launch option selected.' }
  if ((Invoke-QuietRemoval $alternate) -ne 2) { throw 'Removal did not wait for the open Most window.' }
  Confirm-Installation $alternate
  if (!$app.CloseMainWindow() -or !$app.WaitForExit(30000)) { throw 'Most did not close normally.' }
  $tunnelPath = Join-Path $alternate 'resources\tunnel\tunnel.exe'
  $closed = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    $running = @(Get-CimInstance Win32_Process -Filter "Name = 'Most.exe' OR Name = 'tunnel.exe'" |
      Where-Object { $_.ExecutablePath -in @($appPath, $tunnelPath) })
    if (!$running.Count) { $closed = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (!$closed) { throw 'Most still had a process in the installation folder after closing.' }
  $helper = Join-Path (Split-Path -Parent (Split-Path -Parent $setup)) 'installer-helper.exe'
  & $helper check installed $alternate
  if ($LASTEXITCODE) { throw 'The alternate folder failed the installed path check before removal.' }
  for ($attempt = 0; $attempt -lt 4; $attempt++) {
    $exitCode = Invoke-QuietRemoval $alternate
    if ($exitCode -eq 0) { break }
    if ($exitCode -ne 2) { throw "Alternate-folder removal failed with code $exitCode." }
    Confirm-Installation $alternate
    Start-Sleep -Seconds 2
  }
  if ($exitCode -ne 0 -or (Find-MostRegistration)) { throw 'Alternate-folder removal failed after Most closed.' }
  Confirm-Profile
  'Custom folder, unchecked shortcuts, and opt-in window launch passed.' |
    Set-Content -LiteralPath (Join-Path $evidence.FullName 'wizard.txt')
}

if ((Test-Path -LiteralPath $profile) -or (Test-Path -LiteralPath $standardDir) -or (Find-MostRegistration)) {
  throw 'Expected a clean runner.'
}

New-Item -ItemType Directory -Path (Split-Path -Parent $profile) | Out-Null
$fixture = [Text.Encoding]::UTF8.GetBytes('{"subscriptions":[],"selectedId":""}')
[IO.File]::WriteAllBytes($profile, [Security.Cryptography.ProtectedData]::Protect(
    $fixture, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
$profileHash = (Get-FileHash -LiteralPath $profile).Hash

if ((Invoke-Installer $Legacy) -ne 0) { throw 'Published 0.2.0 did not install.' }
Confirm-Installation $standardDir
if (-not (Test-Path -LiteralPath $startMenu)) { throw 'Published setup did not create its Start menu shortcut.' }
Remove-Item -LiteralPath $startMenu
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($desktop)
$shortcut.TargetPath = '%ProgramFiles%\Most\Most.exe'
$shortcut.Save()

if ((Invoke-Installer $Setup "/S /D=$unexpectedDir") -ne 0) { throw 'Upgrade failed.' }
Confirm-Installation $standardDir
if (Test-Path -LiteralPath $unexpectedDir) { throw 'Upgrade redirected the registered install path.' }
if ((Test-Path -LiteralPath $startMenu) -or !(Test-Path -LiteralPath $desktop)) {
  throw 'Quiet upgrade did not retain the existing shortcut choices.'
}
Confirm-Profile

$shortcut.TargetPath = Join-Path $standardDir 'Most.exe'
$shortcut.Save()
if (Get-Process Most -ErrorAction SilentlyContinue) { throw 'Quiet upgrade started Most.' }
if ((Invoke-Installer $Setup) -ne 0) { throw 'Repeated installation failed.' }
Confirm-Installation $standardDir
if (!(Test-Path -LiteralPath $desktop)) { throw 'Repeat setup lost the desktop shortcut with an absolute target.' }
if (Get-Process Most -ErrorAction SilentlyContinue) { throw 'Quiet setup started Most.' }
Confirm-Profile

$version = (Find-MostRegistration).DisplayVersion
Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value '99.0.0'
try {
  if ((Invoke-Installer $Setup) -ne 2) { throw 'Setup allowed a downgrade from the fixture version.' }
  Confirm-Installation $standardDir
  Confirm-Profile
} finally {
  Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value $version
}

if ((Invoke-QuietRemoval $standardDir '/S --delete-app-data') -ne 2) {
  throw 'Setup accepted personal data removal outside the interactive wizard.'
}
Confirm-Installation $standardDir
Confirm-Profile

if ((Invoke-QuietRemoval $standardDir) -ne 0) { throw 'Quiet removal failed.' }
foreach ($leftover in @($uninstallKey, $installKey, (Join-Path $standardDir 'Most.exe'), $startMenu, $desktop)) {
  if (Test-Path -LiteralPath $leftover) { throw "Quiet removal left $leftover" }
}
Confirm-Profile

if ((Invoke-Installer $Setup "/S /D=$unexpectedDir") -ne 0) { throw 'Quiet clean install failed.' }
Confirm-Installation $standardDir
if (Get-Process Most -ErrorAction SilentlyContinue) { throw 'Quiet setup started Most.' }
if (Test-Path -LiteralPath $unexpectedDir) { throw 'Quiet install created an unapproved path.' }
if (!(Test-Path -LiteralPath $startMenu) -or (Test-Path -LiteralPath $desktop)) {
  throw 'Quiet clean install used unexpected shortcut defaults.'
}
if ((Invoke-QuietRemoval $standardDir) -ne 0 -or (Find-MostRegistration)) {
  throw 'Quiet removal after a clean install failed.'
}
Confirm-Profile

if ($Interactive) { Test-InstallWizard }

# The disposable runner still has the empty encrypted profile from the upgrade.
node (Join-Path $PSScriptRoot 'check-most-window.cjs')
if ($LASTEXITCODE) { throw 'The unpacked Most window did not load correctly.' }
Confirm-Profile

Get-FileHash -LiteralPath $setup, $legacy | Format-Table -AutoSize | Out-String |
  Set-Content -LiteralPath (Join-Path $evidence.FullName 'sha256.txt')
Write-Host 'Published upgrade, repeat install, quiet removal and DPAPI profile retention passed.'
