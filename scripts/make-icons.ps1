# Generates the extension icons (royal-blue rounded tile with a cream padlock + timer dial).
# Usage:  pwsh scripts/make-icons.ps1
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot '..\extension\icons'
New-Item -ItemType Directory -Force $outDir | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function Draw-Icon([int]$size, [float]$padding) {
    $S = 512
    $bmp = New-Object System.Drawing.Bitmap $S, $S
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = $S * $padding
    $tile = $S - 2 * $pad
    $bg = New-RoundedPath $pad $pad $tile $tile ($tile * 0.22)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
        (New-Object System.Drawing.PointF $pad, $pad),
        (New-Object System.Drawing.PointF ($pad + $tile), ($pad + $tile)),
        [System.Drawing.Color]::FromArgb(255, 26, 99, 196),
        [System.Drawing.Color]::FromArgb(255, 1, 58, 133))
    $g.FillPath($brush, $bg)

    $cream = [System.Drawing.Color]::FromArgb(255, 248, 243, 240)  # cream #F8F3F0
    $u = $tile / 100.0
    $ox = $pad; $oy = $pad

    # Shackle
    $pen = New-Object System.Drawing.Pen $cream, (9 * $u)
    $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
    $g.DrawArc($pen, $ox + 32 * $u, $oy + 18 * $u, 36 * $u, 36 * $u, 180, 180)
    $g.DrawLine($pen, $ox + 32 * $u, $oy + 36 * $u, $ox + 32 * $u, $oy + 46 * $u)
    $g.DrawLine($pen, $ox + 68 * $u, $oy + 36 * $u, $ox + 68 * $u, $oy + 46 * $u)

    # Body
    $body = New-RoundedPath ($ox + 20 * $u) ($oy + 42 * $u) (60 * $u) (42 * $u) (10 * $u)
    $g.FillPath((New-Object System.Drawing.SolidBrush $cream), $body)

    # Timer dial cut into the body
    $brand = [System.Drawing.Color]::FromArgb(255, 1, 75, 170)  # brand #014BAA
    $dialPen = New-Object System.Drawing.Pen $brand, (6 * $u)
    $dialPen.StartCap = 'Round'; $dialPen.EndCap = 'Round'
    $g.DrawArc($dialPen, $ox + 38 * $u, $oy + 51 * $u, 24 * $u, 24 * $u, -90, 270)
    $g.DrawLine($dialPen, $ox + 50 * $u, $oy + 63 * $u, $ox + 50 * $u, $oy + 56 * $u)

    $g.Dispose()

    $out = New-Object System.Drawing.Bitmap $size, $size
    $g2 = [System.Drawing.Graphics]::FromImage($out)
    $g2.InterpolationMode = 'HighQualityBicubic'
    $g2.SmoothingMode = 'AntiAlias'
    $g2.PixelOffsetMode = 'HighQuality'
    $g2.Clear([System.Drawing.Color]::Transparent)
    $g2.DrawImage($bmp, 0, 0, $size, $size)
    $g2.Dispose()
    $bmp.Dispose()
    return $out
}

# Small sizes fill the canvas; 128px keeps the Web Store's recommended 16px transparent margin.
$specs = @{ 16 = 0.0; 32 = 0.0; 48 = 0.03; 128 = 0.125 }
foreach ($size in $specs.Keys) {
    $img = Draw-Icon $size $specs[$size]
    $path = Join-Path $outDir "icon$size.png"
    $img.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $img.Dispose()
    Write-Output "wrote $path"
}
