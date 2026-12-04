# Builds dist/keyfort-<version>.zip with manifest.json at the zip root (what the Web Store expects).
# Usage:  pwsh scripts/package.ps1    (or: npm run package)
#   -SkipOAuthCheck  build even though manifest.json still has the placeholder OAuth client ID
# A development-only "key" entry in manifest.json (see GOOGLE_SETUP.md) is left out of the zip.
param([switch]$SkipOAuthCheck)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$src = Join-Path $root 'extension'
$dist = Join-Path $root 'dist'
$manifestPath = Join-Path $src 'manifest.json'
$manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
$zip = Join-Path $dist "keyfort-$($manifest.version).zip"

if (-not $SkipOAuthCheck -and $manifest.oauth2.client_id -like 'YOUR_CLIENT_ID*') {
    throw "manifest.json still has the placeholder OAuth client ID, so Google Drive sync would not work. See GOOGLE_SETUP.md (or pass -SkipOAuthCheck)."
}

$stage = Join-Path ([System.IO.Path]::GetTempPath()) "keyfort-package-$([guid]::NewGuid())"
Copy-Item $src $stage -Recurse
try {
    if ($manifest.PSObject.Properties.Name -contains 'key') {
        $manifest.PSObject.Properties.Remove('key')
        $manifest | ConvertTo-Json -Depth 20 | Set-Content (Join-Path $stage 'manifest.json') -Encoding utf8NoBOM
        Write-Output 'Left the development "key" entry out of the packaged manifest.json'
    }
    New-Item -ItemType Directory -Force $dist | Out-Null
    if (Test-Path $zip) { Remove-Item $zip -Confirm:$false }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
} finally {
    Remove-Item $stage -Recurse -Force -Confirm:$false
}

$entries = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
    Write-Output "Created $zip ($([math]::Round((Get-Item $zip).Length / 1KB)) KB)"
    $entries.Entries | ForEach-Object { "  $($_.FullName)" }
} finally {
    $entries.Dispose()
}
