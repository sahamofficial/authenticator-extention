# Crops a browser screenshot to a 16:10 region and saves it as a 1280x800 24-bit PNG (no alpha),
# the format the Chrome Web Store requires.
# Usage: pwsh scripts/make-store-screenshot.ps1 -In shot.png -Out store-assets/screenshot-1.png `
#          -X 174 -Y 102 -Height 970          (Width is derived from Height for a 16:10 crop)
param(
    [Parameter(Mandatory)] [string]$In,
    [Parameter(Mandatory)] [string]$Out,
    [Parameter(Mandatory)] [int]$X,
    [Parameter(Mandatory)] [int]$Y,
    [Parameter(Mandatory)] [int]$Height
)
Add-Type -AssemblyName System.Drawing
$Width = [int][math]::Round($Height * 1.6)
$Out = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) $Out))  # .NET doesn't follow PowerShell's cwd
$src = [System.Drawing.Image]::FromFile((Resolve-Path $In))
try {
    if ($X + $Width -gt $src.Width -or $Y + $Height -gt $src.Height) {
        throw "Crop $($Width)x$Height at ($X,$Y) is outside the $($src.Width)x$($src.Height) image"
    }
    $bmp = New-Object System.Drawing.Bitmap 1280, 800, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.SmoothingMode = 'HighQuality'
    $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0, 0, 1280, 800),
        (New-Object System.Drawing.Rectangle $X, $Y, $Width, $Height), [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()
    $dir = Split-Path -Parent $Out
    if ($dir) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Output "wrote $Out (1280x800, 24-bit, from $($Width)x$Height crop)"
} finally {
    $src.Dispose()
}
