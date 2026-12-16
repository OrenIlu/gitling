# Draws every app icon in src-tauri/icons from the 16 x 16 pixel-art sprout pot
# (the same sprite as the tray icon in src-tauri/src/icon.rs).
# Each size uses whole-pixel nearest-neighbour scaling so the pixel art stays crisp,
# which is why this doesn't go through `npx tauri icon` (that resamples smoothly).
# Run: powershell -File scripts/make-icons.ps1
Add-Type -AssemblyName System.Drawing

$pot = @(
    '...lgg..ggl.....',
    '....gGttGg......',
    '......tt........',
    '......tt........',
    '..oooooooooo....',
    '..orrrrrrrPo....',
    '..oooooooooo....',
    '...opppppPo.....',
    '...opppppPo.....',
    '....oooooo......'
)
# Case-sensitive (PowerShell's @{} is not): g/G and p/P are different shades.
$colours = New-Object 'System.Collections.Generic.Dictionary[string,string]'
$colours['l'] = 'a6e07a'; $colours['g'] = '6dbb4f'; $colours['G'] = '3f8a3a'; $colours['t'] = '4f8f3a'
$colours['o'] = '3b2a20'; $colours['r'] = 'e08a5a'; $colours['p'] = 'c8693e'; $colours['P'] = '9c4a2a'
$outDir = Join-Path (Split-Path $PSScriptRoot -Parent) 'src-tauri\icons'

function New-PotIcon([int]$size) {
    # Centre the 10 x 10 sprite (columns 2..11) in a 16 x 16 grid: shift right 1, down 3.
    $k = [Math]::Max(1, [Math]::Floor($size / 16))
    $off = [Math]::Floor(($size - 16 * $k) / 2)
    $bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::Transparent)
    for ($y = 0; $y -lt $pot.Count; $y++) {
        $row = $pot[$y]
        for ($x = 0; $x -lt $row.Length; $x++) {
            $hex = $null
            if (-not $colours.TryGetValue([string]$row[$x], [ref]$hex)) { continue }
            $c = [System.Drawing.Color]::FromArgb(255, [Convert]::ToInt32($hex.Substring(0, 2), 16), [Convert]::ToInt32($hex.Substring(2, 2), 16), [Convert]::ToInt32($hex.Substring(4, 2), 16))
            $brush = New-Object System.Drawing.SolidBrush $c
            $g.FillRectangle($brush, $off + ($x + 1) * $k, $off + ($y + 3) * $k, $k, $k)
            $brush.Dispose()
        }
    }
    $g.Dispose()
    $bmp
}

function Get-PngBytes([int]$size) {
    $bmp = New-PotIcon $size
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    , $ms.ToArray()
}

# PNG files
$pngs = [ordered]@{
    '32x32.png' = 32; '64x64.png' = 64; '128x128.png' = 128; '128x128@2x.png' = 256; 'icon.png' = 1024
    'Square30x30Logo.png' = 30; 'Square44x44Logo.png' = 44; 'Square71x71Logo.png' = 71; 'Square89x89Logo.png' = 89
    'Square107x107Logo.png' = 107; 'Square142x142Logo.png' = 142; 'Square150x150Logo.png' = 150
    'Square284x284Logo.png' = 284; 'Square310x310Logo.png' = 310; 'StoreLogo.png' = 50
}
foreach ($name in $pngs.Keys) {
    [IO.File]::WriteAllBytes((Join-Path $outDir $name), (Get-PngBytes $pngs[$name]))
}

# icon.ico: PNG-compressed entries (supported since Windows Vista).
$icoSizes = 16, 24, 32, 48, 64, 128, 256
$images = $icoSizes | ForEach-Object { , (Get-PngBytes $_) }
$ms = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ms
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$icoSizes.Count)
$offset = 6 + 16 * $icoSizes.Count
for ($i = 0; $i -lt $icoSizes.Count; $i++) {
    $s = $icoSizes[$i]; $len = $images[$i].Length
    $w.Write([byte]($s % 256)); $w.Write([byte]($s % 256))   # 256 is stored as 0
    $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([UInt16]1); $w.Write([UInt16]32)
    $w.Write([UInt32]$len); $w.Write([UInt32]$offset)
    $offset += $len
}
foreach ($img in $images) { $w.Write($img) }
$w.Flush()
[IO.File]::WriteAllBytes((Join-Path $outDir 'icon.ico'), $ms.ToArray())

# icon.icns (macOS): PNG entries; sizes are big-endian.
function Write-BE32($writer, [UInt32]$v) { $b = [BitConverter]::GetBytes($v); [Array]::Reverse($b); $writer.Write($b) }
$icns = @(@('ic07', 128), @('ic08', 256), @('ic09', 512), @('ic10', 1024))
$entries = $icns | ForEach-Object { , @($_[0], (Get-PngBytes $_[1])) }
$total = 8; foreach ($e in $entries) { $total += 8 + $e[1].Length }
$ms = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ms
$w.Write([Text.Encoding]::ASCII.GetBytes('icns')); Write-BE32 $w $total
foreach ($e in $entries) {
    $w.Write([Text.Encoding]::ASCII.GetBytes($e[0])); Write-BE32 $w (8 + $e[1].Length); $w.Write($e[1])
}
$w.Flush()
[IO.File]::WriteAllBytes((Join-Path $outDir 'icon.icns'), $ms.ToArray())

"Wrote icons to $outDir"
