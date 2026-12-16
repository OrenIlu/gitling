# Generates app-icon.png (1024x1024): a blue rounded square with a white git-branch glyph.
# Run: powershell -File scripts/make-icon.ps1 ; then: npx tauri icon app-icon.png
Add-Type -AssemblyName System.Drawing
$size = 1024
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)

# rounded square background
$r = 220; $m = 40; $w = $size - 2 * $m
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc($m, $m, $r, $r, 180, 90)
$path.AddArc($m + $w - $r, $m, $r, $r, 270, 90)
$path.AddArc($m + $w - $r, $m + $w - $r, $r, $r, 0, 90)
$path.AddArc($m, $m + $w - $r, $r, $r, 90, 90)
$path.CloseFigure()
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $size, $size), ([System.Drawing.Color]::FromArgb(255, 78, 161, 255)), ([System.Drawing.Color]::FromArgb(255, 0, 103, 192))
$g.FillPath($brush, $path)

# glyph on a 24-unit grid, scaled into the middle 640px
$k = 640 / 24.0; $o = (1024 - 640) / 2
function P([double]$v) { return [single]($o + $v * $k) }
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([single](2.2 * $k))
$pen.StartCap = 'Round'; $pen.EndCap = 'Round'
$g.DrawLine($pen, (P 6), (P 3), (P 6), (P 15))
$g.DrawEllipse($pen, (P 15), (P 3), [single](6 * $k), [single](6 * $k))
$g.DrawEllipse($pen, (P 3), (P 15), [single](6 * $k), [single](6 * $k))
# arc centred (9,9) radius 9 from angle 0 to 90
$g.DrawArc($pen, (P 0), (P 0), [single](18 * $k), [single](18 * $k), 0, 90)

$out = Join-Path (Split-Path $PSScriptRoot -Parent) 'app-icon.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "wrote $out"
