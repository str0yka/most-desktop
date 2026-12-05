param([switch] $UnsignedPreview)

$ErrorActionPreference = 'Stop'
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
$setup = "dist/installer/Most-${version}-win-x64-setup.exe"
$app = 'dist/installer/win-unpacked'
$wintun = Join-Path $app 'resources/tunnel/wintun.dll'

if ((Get-FileHash -LiteralPath $wintun).Hash -ne (Get-FileHash -LiteralPath 'dist/wintun.dll').Hash) {
  throw 'The packaged Wintun DLL differs from the original DLL.'
}
if ((Get-AuthenticodeSignature -LiteralPath $wintun).Status -ne 'Valid') {
  throw 'The packaged Wintun DLL has an invalid vendor signature.'
}

if (!$UnsignedPreview) {
  $signer = $null
  foreach ($file in @($setup, 'dist/installer-helper.exe', (Join-Path $app 'Most.exe'), (Join-Path $app 'resources/tunnel/tunnel.exe'))) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
      throw "Expected a valid timestamped Authenticode signature for $file."
    }

    $certificate = $signature.SignerCertificate
    if ($signer -and $certificate.Thumbprint -ne $signer.Thumbprint) {
      throw "The publisher of $file differs from the installer publisher."
    }
    $signer = $certificate
  }
  Write-Output "Verified Windows publisher $($signer.Subject)"
}

$preview = 'dist/release-preview'
New-Item -ItemType Directory -Force -Path $preview | Out-Null
Copy-Item -LiteralPath $setup -Destination $preview
