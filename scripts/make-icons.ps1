# Generates the extension icons (indigo rounded tile with a white padlock + timer dial).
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
        [System.Drawing.Color]::FromArgb(255, 99, 102, 241),
        [System.Drawing.Color]::FromArgb(255, 67, 56, 202))
    $g.FillPath($brush, $bg)

    $white = [System.Drawing.Color]::White
    $u = $tile / 100.0
    $ox = $pad; $oy = $pad

    # Shackle
    $pen = New-Object System.Drawing.Pen $white, (9 * $u)
    $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
    $g.DrawArc($pen, $ox + 32 * $u, $oy + 18 * $u, 36 * $u, 36 * $u, 180, 180)
    $g.DrawLine($pen, $ox + 32 * $u, $oy + 36 * $u, $ox + 32 * $u, $oy + 46 * $u)
    $g.DrawLine($pen, $ox + 68 * $u, $oy + 36 * $u, $ox + 68 * $u, $oy + 46 * $u)

    # Body
    $body = New-RoundedPath ($ox + 20 * $u) ($oy + 42 * $u) (60 * $u) (42 * $u) (10 * $u)
    $g.FillPath((New-Object System.Drawing.SolidBrush $white), $body)

    # Timer dial cut into the body
    $indigo = [System.Drawing.Color]::FromArgb(255, 79, 70, 229)
    $dialPen = New-Object System.Drawing.Pen $indigo, (6 * $u)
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
