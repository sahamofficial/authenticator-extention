# Generates store-assets/promo-small-440x280.png (the Web Store's required small promo tile).
# Run make-icons.ps1 first.   Usage: pwsh scripts/make-promo-tile.ps1
Add-Type -AssemblyName System.Drawing
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$outDir = Join-Path $root 'store-assets'
New-Item -ItemType Directory -Force $outDir | Out-Null

$W = 440; $H = 280
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.InterpolationMode = 'HighQualityBicubic'

$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
    (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $W, $H),
    [System.Drawing.Color]::FromArgb(255, 28, 30, 53), [System.Drawing.Color]::FromArgb(255, 61, 66, 117))
$g.FillRectangle($bg, 0, 0, $W, $H)

$icon = [System.Drawing.Image]::FromFile((Join-Path $root 'extension\icons\icon128.png'))
$g.DrawImage($icon, 28, 76, 128, 128)
$icon.Dispose()

$cream = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 238, 235, 218))
$soft = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 201, 202, 222))
$title = New-Object System.Drawing.Font 'Segoe UI Semibold', 30, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$body = New-Object System.Drawing.Font 'Segoe UI', 16, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('OTP Vault', $title, $cream, 168, 92)
$g.DrawString("Encrypted 2FA codes`nright in your browser", $body, $soft, 170, 136)

$g.Dispose()
$out = Join-Path $outDir 'promo-small-440x280.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "wrote $out"
