param(
  [Parameter(Mandatory)] [string] $VerifyWindow,
  [string] $PackagedExe,
  [string] $LegacyExe,
  [string] $Setup,
  [string] $Update
)

$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Use an elevated disposable Windows runner.'
}

$fixturePath = Join-Path $env:APPDATA 'tunnel-vpn/profiles.bin'
if (Test-Path -LiteralPath $fixturePath) {
  throw 'The disposable Windows profile must start empty.'
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $fixturePath) | Out-Null
$fixture = '{"subscriptions":[{"id":"smoke","name":"Installer Smoke","servers":[{"id":"one","name":"Helsinki","config":{"protocol":"freedom"}}]}],"selectedId":"smoke:one"}'
$plain = [Text.Encoding]::UTF8.GetBytes($fixture)
$data = [Security.Cryptography.ProtectedData]::Protect($plain, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[IO.File]::WriteAllBytes($fixturePath, $data)
$profileHash = (Get-FileHash -LiteralPath $fixturePath).Hash
$port = 49211

function Invoke-Setup([string] $File, [string] $Arguments = '/S') {
  $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
  if (-not $process.WaitForExit(90000)) {
    throw "Setup did not exit: $File"
  }
  $process.ExitCode
}

function Invoke-Uninstall([string] $File) {
  $uninstallerCopy = Join-Path $env:RUNNER_TEMP "Most-Uninstall-$(New-Guid).exe"
  Copy-Item -LiteralPath $File -Destination $uninstallerCopy
  Invoke-Setup $uninstallerCopy "/S _?=$(Split-Path -Parent $File)"
}

function Start-Most([string] $File) {
  Write-Host "Launching $File"
  $script:appStderr = Join-Path $env:RUNNER_TEMP "most-$(New-Guid).log"
  $script:probeProcess = Start-Process -FilePath $File -WorkingDirectory (Split-Path -Parent $File) `
    -ArgumentList @("--remote-debugging-port=$port", '--enable-logging=stderr') -RedirectStandardError $script:appStderr -PassThru
  $script:probeProcess
}

function Confirm-Window([string] $Mode) {
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    node $VerifyWindow $port $Mode
    if ($LASTEXITCODE -eq 0) { return }
    if ($script:probeProcess.HasExited) { break }
    Start-Sleep -Milliseconds 500
  }
  $script:probeProcess.Refresh()
  Write-Host "Most process started with PID $($script:probeProcess.Id). Exited $($script:probeProcess.HasExited)."
  if ($script:probeProcess.HasExited) { Write-Host "Most exit code $($script:probeProcess.ExitCode)." }
  Get-Content -LiteralPath $script:appStderr -ErrorAction Continue
  throw "Most window verification failed (exit $LASTEXITCODE)."
}

function Close-Most($Process, [string] $Exe) {
  $Process.Refresh()
  if ($Process.HasExited -or -not $Process.CloseMainWindow() -or -not $Process.WaitForExit(30000)) {
    throw 'Most did not close normally.'
  }
  $tunnel = Join-Path (Split-Path -Parent $Exe) 'resources/tunnel/tunnel.exe'
  if (Get-CimInstance Win32_Process -Filter "Name = 'tunnel.exe'" | Where-Object ExecutablePath -EQ $tunnel) {
    throw 'A tunnel process remained after closing Most.'
  }
}

if ($PackagedExe) {
  if ($LegacyExe) {
    $app = Start-Most $LegacyExe
    Confirm-Window
    Close-Most $app $LegacyExe
    Write-Output 'Portable ZIP opened the DPAPI fixture.'
  }
  $app = Start-Most $PackagedExe
  Confirm-Window
  Close-Most $app $PackagedExe
  if ((Get-FileHash -LiteralPath $fixturePath).Hash -ne $profileHash) { throw 'Packaged launch overwrote the profile.' }
  Write-Output 'Packaged application rendered assets and opened the existing DPAPI profile.'
  return
}

$exe = Join-Path $env:ProgramFiles 'Most/Most.exe'
$shortcut = Join-Path $env:ProgramData 'Microsoft/Windows/Start Menu/Programs/Most.lnk'
if ((Invoke-Setup $Setup) -ne 0 -or -not (Test-Path -LiteralPath $exe) -or -not (Test-Path -LiteralPath $shortcut)) {
  throw 'First installation did not register the application and shortcut.'
}
$originalHash = (Get-FileHash -LiteralPath $exe).Hash
$app = Start-Most $exe
Confirm-Window

$uninstaller = (Get-ChildItem -LiteralPath (Split-Path -Parent $exe) -Filter '*Uninstall*.exe' -File).FullName
if (-not $uninstaller) { throw 'Uninstaller is missing.' }
if (-not $Update) {
  $wintun = Join-Path (Split-Path -Parent $exe) 'resources/tunnel/wintun.dll'
  if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -notlike '0.2.0*' -or
      (Get-AuthenticodeSignature -LiteralPath $wintun).Status -ne 'Valid') {
    throw 'The installed app version or Wintun signature is wrong.'
  }
  Close-Most $app $exe
  if ((Invoke-Uninstall $uninstaller) -ne 0 -or (Test-Path -LiteralPath $exe) -or
      (Test-Path -LiteralPath $shortcut) -or (Get-FileHash -LiteralPath $fixturePath).Hash -ne $profileHash) {
    throw 'Candidate uninstallation or profile retention failed.'
  }
  Write-Output 'The exact 0.2.0 Preview installed, opened Most, read the profile and uninstalled on Windows.'
  return
}
if ((Invoke-Setup $Update) -eq 0) { throw 'Upgrade succeeded while Most was open.' }
if ((Invoke-Uninstall $uninstaller) -eq 0) { throw 'Uninstall succeeded while Most was open.' }
if ((Get-FileHash -LiteralPath $exe).Hash -ne $originalHash -or $app.HasExited) { throw 'Blocked operation changed files or closed Most.' }
Confirm-Window
Write-Output 'Upgrade and uninstall were blocked with Most open.'

Close-Most $app $exe
if ((Invoke-Setup $Update) -ne 0 -or (Get-FileHash -LiteralPath $exe).Hash -eq $originalHash) { throw 'Upgrade did not replace Most.' }
if ((Invoke-Setup $Update) -ne 0) { throw 'Reapplying the same version failed.' }
$app = Start-Most $exe
Confirm-Window
Close-Most $app $exe
$uninstaller = (Get-ChildItem -LiteralPath (Split-Path -Parent $exe) -Filter '*Uninstall*.exe' -File).FullName
if ((Invoke-Uninstall $uninstaller) -ne 0 -or (Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $shortcut)) {
  throw 'Uninstall did not remove the application and shortcut.'
}
if ((Get-FileHash -LiteralPath $fixturePath).Hash -ne $profileHash) { throw 'Upgrade or uninstall changed the user profile.' }
if ((Invoke-Setup $Update) -ne 0) { throw 'Reinstall failed.' }
$app = Start-Most $exe
Confirm-Window
Write-Output 'Installed, upgraded, repeated, uninstalled and reinstalled with the same DPAPI profile.'

$externalRoutes = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' |
  ForEach-Object { "$($_.InterfaceIndex) $($_.NextHop)" } | Sort-Object)
node $VerifyWindow $port 'connect'
$connected = $false
if ($LASTEXITCODE -eq 0) {
  for ($attempt = 0; $attempt -lt 12; $attempt++) {
    Start-Sleep -Seconds 1
    node $VerifyWindow $port 'connected'
    if ($LASTEXITCODE -eq 0) {
      $connected = $true
      break
    }
  }
}
if ($connected) {
  if ((Invoke-Setup $Update) -eq 0 -or $app.HasExited) { throw 'Upgrade should wait for the active Windows tunnel.' }
  Write-Output 'Upgrade was blocked with the test TUN connected.'
} else {
  Write-Warning 'The disposable Windows runner did not establish the test TUN.'
}
Close-Most $app $exe
if ($connected) {
  $remainingRoutes = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' |
    ForEach-Object { "$($_.InterfaceIndex) $($_.NextHop)" } | Sort-Object)
  if (($externalRoutes -join '|') -ne ($remainingRoutes -join '|')) { throw 'The default routes changed after Most closed.' }
  Write-Output 'The default routes were restored after stopping the test TUN.'
}
