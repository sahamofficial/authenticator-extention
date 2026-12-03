# Builds dist/otp-vault-<version>.zip with manifest.json at the zip root (what the Web Store expects).
# Usage:  pwsh scripts/package.ps1    (or: npm run package)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$src = Join-Path $root 'extension'
$dist = Join-Path $root 'dist'
$manifest = Get-Content (Join-Path $src 'manifest.json') -Raw | ConvertFrom-Json
$zip = Join-Path $dist "otp-vault-$($manifest.version).zip"

New-Item -ItemType Directory -Force $dist | Out-Null
if (Test-Path $zip) { Remove-Item $zip -Confirm:$false }
[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$entries = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
    Write-Output "Created $zip ($([math]::Round((Get-Item $zip).Length / 1KB)) KB)"
    $entries.Entries | ForEach-Object { "  $($_.FullName)" }
} finally {
    $entries.Dispose()
}
