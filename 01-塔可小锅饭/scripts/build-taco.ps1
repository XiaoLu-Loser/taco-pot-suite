$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'release-portable\塔可小锅饭'
$resSrc = Join-Path $root 'resources'

Write-Host "[1/6] Generating Taco Pot icons..."
Add-Type -AssemblyName System.Drawing

function New-TacoBitmap([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [float]$size
    $pad = $s * 0.04
    $w = $s - $pad * 2
    $rad = $s * 0.24

    # Rounded square warm amber -> sunset coral gradient tile
    $bgPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $rad * 2
    $bgPath.AddArc($pad, $pad, $d, $d, 180, 90)
    $bgPath.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
    $bgPath.AddArc($pad + $w - $d, $pad + $w - $d, $d, $d, 0, 90)
    $bgPath.AddArc($pad, $pad + $w - $d, $d, $d, 90, 90)
    $bgPath.CloseFigure()

    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(0.0, 0.0)),
        (New-Object System.Drawing.PointF($s, $s)),
        [System.Drawing.Color]::FromArgb(255, 245, 158, 11),
        [System.Drawing.Color]::FromArgb(255, 234, 67, 89)
    )
    $g.FillPath($bgBrush, $bgPath)

    # Smooth top-to-bottom glass highlight (no wrap seam)
    $sheenBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(0.0, 0.0)),
        (New-Object System.Drawing.PointF(0.0, $s)),
        [System.Drawing.Color]::FromArgb(60, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
    )
    $cb = New-Object System.Drawing.Drawing2D.ColorBlend(3)
    $cb.Positions = [float[]]@(0.0, 0.45, 1.0)
    $cb.Colors = [System.Drawing.Color[]]@(
        [System.Drawing.Color]::FromArgb(62, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 0, 0, 0)
    )
    $sheenBrush.InterpolationColors = $cb
    $g.FillPath($sheenBrush, $bgPath)

    # Soft ground shadow beneath taco shell
    $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(46, 120, 24, 18))
    $g.FillEllipse($shadowBrush, [float]($s * 0.20), [float]($s * 0.67), [float]($s * 0.60), [float]($s * 0.09))
    $shadowBrush.Dispose()

    # Filling peek (fresh green lettuce & tomato coral arcs peeking above shell)
    $lettuceBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 74, 222, 128))
    $g.FillEllipse($lettuceBrush, [float]($s * 0.25), [float]($s * 0.36), [float]($s * 0.22), [float]($s * 0.20))
    $g.FillEllipse($lettuceBrush, [float]($s * 0.43), [float]($s * 0.31), [float]($s * 0.22), [float]($s * 0.22))
    $g.FillEllipse($lettuceBrush, [float]($s * 0.57), [float]($s * 0.38), [float]($s * 0.19), [float]($s * 0.18))

    $tomatoBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 254, 240, 138))
    $g.FillEllipse($tomatoBrush, [float]($s * 0.36), [float]($s * 0.35), [float]($s * 0.14), [float]($s * 0.14))
    $g.FillEllipse($tomatoBrush, [float]($s * 0.53), [float]($s * 0.36), [float]($s * 0.13), [float]($s * 0.13))

    # Crisp golden taco shell semicircle
    $sx = [float]($s * 0.17); $sy = [float]($s * 0.36); $sw = [float]($s * 0.66)
    $shellPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $shellPath.AddPie($sx, $sy, $sw, $sw, 180.0, 180.0)
    $shellPath.CloseFigure()

    $sx2 = [float]($s * 0.83); $sy2 = [float]($s * 0.72)
    $shellBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF($sx, $sy)),
        (New-Object System.Drawing.PointF($sx2, $sy2)),
        [System.Drawing.Color]::FromArgb(255, 255, 251, 235),
        [System.Drawing.Color]::FromArgb(255, 253, 224, 155)
    )
    $g.FillPath($shellBrush, $shellPath)

    # Warm toasted dots on shell
    $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(140, 217, 119, 6))
    $ds = [float]($s * 0.045)
    $dsBig = [float]($ds * 1.1)
    $g.FillEllipse($dotBrush, [float]($s * 0.34), [float]($s * 0.56), $ds, $ds)
    $g.FillEllipse($dotBrush, [float]($s * 0.50), [float]($s * 0.49), $dsBig, $dsBig)
    $g.FillEllipse($dotBrush, [float]($s * 0.62), [float]($s * 0.58), $ds, $ds)

    # Sparkle star top-right (echoing original GG icon family)
    $starBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245, 255, 251, 214))
    $cx = [float]($s * 0.78); $cy = [float]($s * 0.22); $r1 = [float]($s * 0.09); $r2 = [float]($s * 0.026)
    $pts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF($cx, [float]($cy - $r1))),
        (New-Object System.Drawing.PointF([float]($cx + $r2), [float]($cy - $r2))),
        (New-Object System.Drawing.PointF([float]($cx + $r1), $cy)),
        (New-Object System.Drawing.PointF([float]($cx + $r2), [float]($cy + $r2))),
        (New-Object System.Drawing.PointF($cx, [float]($cy + $r1))),
        (New-Object System.Drawing.PointF([float]($cx - $r2), [float]($cy + $r2))),
        (New-Object System.Drawing.PointF([float]($cx - $r1), $cy)),
        (New-Object System.Drawing.PointF([float]($cx - $r2), [float]($cy - $r2)))
    )
    $g.FillPolygon($starBrush, $pts)

    $bgBrush.Dispose(); $sheenBrush.Dispose(); $lettuceBrush.Dispose(); $tomatoBrush.Dispose()
    $shellBrush.Dispose(); $dotBrush.Dispose(); $starBrush.Dispose(); $bgPath.Dispose(); $shellPath.Dispose()
    $g.Dispose()
    return $bmp
}

function Save-MultiSizeIco([string]$icoPath, [int[]]$sizes) {
    $pngBlobs = @()
    foreach ($sz in $sizes) {
        $b = New-TacoBitmap $sz
        $ms = New-Object System.IO.MemoryStream
        $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBlobs += ,($ms.ToArray())
        $ms.Dispose()
        $b.Dispose()
    }
    $fs = New-Object System.IO.FileStream($icoPath, [System.IO.FileMode]::Create)
    $bw = New-Object System.IO.BinaryWriter($fs)
    $bw.Write([uint16]0) # reserved
    $bw.Write([uint16]1) # icon type
    $bw.Write([uint16]$sizes.Length)
    $offset = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
        $sz = $sizes[$i]
        $blob = $pngBlobs[$i]
        $bw.Write([byte]($(if ($sz -ge 256) { 0 } else { $sz })))
        $bw.Write([byte]($(if ($sz -ge 256) { 0 } else { $sz })))
        $bw.Write([byte]0)
        $bw.Write([byte]0)
        $bw.Write([uint16]1)
        $bw.Write([uint16]32)
        $bw.Write([uint32]$blob.Length)
        $bw.Write([uint32]$offset)
        $offset += $blob.Length
    }
    foreach ($blob in $pngBlobs) {
        $bw.Write($blob)
    }
    $bw.Flush(); $bw.Dispose(); $fs.Dispose()
}

$tacoIco = Join-Path $resSrc 'taco-icon.ico'
$taco192 = Join-Path $resSrc 'taco-icon-192.png'
$taco512 = Join-Path $resSrc 'taco-icon-512.png'
Save-MultiSizeIco $tacoIco @(256, 64, 48, 32, 16)
$b192 = New-TacoBitmap 192; $b192.Save($taco192, [System.Drawing.Imaging.ImageFormat]::Png); $b192.Dispose()
$b512 = New-TacoBitmap 512; $b512.Save($taco512, [System.Drawing.Imaging.ImageFormat]::Png); $b512.Dispose()
Write-Host "  Icons generated: $tacoIco"

Write-Host "[2/6] Building TypeScript + Vite renderer..."
Push-Location $root
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

Write-Host "[3/6] Preparing portable directory: $outDir"
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'app\lite') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'web\assets') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'web\themes') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'resources') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'runtime') | Out-Null

# Edition marker so even manual node launch defaults to TACO_POT mode
Set-Content -LiteralPath (Join-Path $outDir 'taco-pot.edition') -Value 'TACO_POT' -Encoding UTF8

Write-Host "[4/6] Bundling lite backend (server.js) and syncing web assets..."
$serverEntry = Join-Path $root 'src\lite\server.ts'
$serverOut = Join-Path $outDir 'app\lite\server.js'
& (Join-Path $root 'node_modules\.bin\esbuild.cmd') $serverEntry --bundle --platform=node --format=cjs --target=node20 --minify "--outfile=$serverOut"
if ($LASTEXITCODE -ne 0) { throw "esbuild failed ($LASTEXITCODE)" }

Copy-Item -LiteralPath (Join-Path $root 'dist\renderer\index.html') -Destination (Join-Path $outDir 'web\index.html') -Force
Remove-Item -Path (Join-Path $outDir 'web\assets\*') -Force -ErrorAction SilentlyContinue
Copy-Item -Path (Join-Path $root 'dist\renderer\assets\*') -Destination (Join-Path $outDir 'web\assets\') -Force

# Update title/icon references inside web/index.html for Taco Pot PWA/Edge window
$htmlPath = Join-Path $outDir 'web\index.html'
$html = Get-Content -LiteralPath $htmlPath -Raw -Encoding UTF8
$html = $html -replace 'GG Gateway', '塔可小锅饭'
$html = $html -replace 'app-icon-192\.png', 'taco-icon-192.png'
Set-Content -LiteralPath $htmlPath -Value $html -Encoding UTF8

# Copy icons, signer runtime resources, themes, and manifest
Copy-Item -LiteralPath $taco192 -Destination (Join-Path $outDir 'web\taco-icon-192.png') -Force
Copy-Item -LiteralPath $taco512 -Destination (Join-Path $outDir 'web\taco-icon-512.png') -Force
Copy-Item -LiteralPath $tacoIco -Destination (Join-Path $outDir 'resources\taco-icon.ico') -Force
Copy-Item -LiteralPath $taco512 -Destination (Join-Path $outDir 'resources\AppIcon.png') -Force
foreach ($rf in @('playground-hook.js', 'playground-site-key.txt')) {
    $rfSrc = Join-Path $resSrc $rf
    if (Test-Path -LiteralPath $rfSrc) {
        Copy-Item -LiteralPath $rfSrc -Destination (Join-Path $outDir ("resources\" + $rf)) -Force
    }
}
if (Test-Path (Join-Path $root 'src\renderer\public\themes')) {
    Copy-Item -Path (Join-Path $root 'src\renderer\public\themes\*') -Destination (Join-Path $outDir 'web\themes\') -Force
}

$manifest = @{
    name = '塔可小锅饭'
    short_name = '塔可小锅饭'
    start_url = '/'
    display = 'standalone'
    background_color = '#0b0e14'
    theme_color = '#f59e0b'
    icons = @(
        @{ src = './taco-icon-192.png'; sizes = '192x192'; type = 'image/png' },
        @{ src = './taco-icon-512.png'; sizes = '512x512'; type = 'image/png' }
    )
} | ConvertTo-Json -Depth 4
Set-Content -LiteralPath (Join-Path $outDir 'web\manifest.webmanifest') -Value $manifest -Encoding UTF8

# Note: Place optional bundled runtime (node.cab / cloudflared.exe / workbuddy2api.exe) in runtime/ if desired.
# Otherwise 塔可小锅饭.exe will use system Node.js / auto-download cloudflared on demand.

Write-Host "[5/6] Compiling 塔可小锅饭.exe launcher..."
$newExe = Join-Path $outDir '塔可小锅饭.new.exe'
$finalExe = Join-Path $outDir '塔可小锅饭.exe'
$launcherCs = Join-Path $root 'src\lite\launcher.cs'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:winexe /optimize+ /d:TACO_POT "/out:$newExe" "/win32icon:$tacoIco" /r:System.dll /r:System.Drawing.dll /r:System.Management.dll /r:System.Windows.Forms.dll $launcherCs
if ($LASTEXITCODE -ne 0) { throw "csc compile failed ($LASTEXITCODE)" }
try {
    Move-Item -LiteralPath $newExe -Destination $finalExe -Force -ErrorAction Stop
} catch {
    Write-Host "  Note: 塔可小锅饭.exe is currently running (unchanged launcher); removing temp build exe."
    Remove-Item -LiteralPath $newExe -Force -ErrorAction SilentlyContinue
}

Write-Host "[6/6] Writing 使用说明.txt..."
$readme = @"
🌮 塔可小锅饭（公网共享分饭便携版）
========================================

1. 启动方式
   双击「塔可小锅饭.exe」即可启动（与原有 GG Gateway 直接打开版端口隔离，互不冲突，可同时运行）。
   - 默认网关 API 端口：18090（管理后台仅限本机 127.0.0.1:18099，绝不暴露到公网）

2. 导入已有账号池
   首次打开后，在「概览」或「账号池」点击「一键导入直接打开版账号」，可安全复制已有 Google 账号（不会改动原版任何文件）。

3. 异地公网分享（不在同一局域网）
   进入左侧「小锅饭分饭」页面：
   - 免费公网 HTTPS（默认）：点击「一键开启公网」，首次会自动下载 Cloudflare Tunnel 官方组件，完成后自动生成 https://xxxx.trycloudflare.com 公网地址。
     * 国内网络建议先点击「检测代理」自动填入本机代理（如 Clash 7890），并保持 HTTP/2 协议。
   - 固定域名隧道：支持填写 Cloudflare Zero Trust Tunnel Token + 固定域名，重启不换地址。
   - 自定义域名 / FRP：填入你自己的公网反代地址（附带一键复制 frpc.toml 模板）。

4. 自由分配成员额度
   点击「新增成员饭票」，可为每位朋友单独创建专属 taco-xxxx Key：
   - 自由设置：每日次数上限、累计总次数上限、每日/总 Token 上限（按万填写）、每分钟限速 RPM、到期时间
   - 模型权限：全部模型或勾选白名单，并支持「按模型精细限额」（如 4C 每天限 5 次，或 WorkBuddy 模型单独限次）
   - 一键点击「复制分享卡片」直接发给朋友，包含 OpenAI / Gemini 地址、专属 Key 与访客自助查额度网页！

5. WorkBuddy 反代引擎（已内置）
   进入左侧「WorkBuddy 反代」页面：
   - 支持「内置托管引擎（runtime\workbuddy2api.exe）」和「连接外部 WorkBuddy2API」两种模式
   - 内置模式支持国内版 CN / 国际版 Global 浏览器扫码登录、导入 Auth JSON、一键批量签到（workbuddy-signin.exe）
   - 开启「合流到小锅饭主网关」后，WorkBuddy 模型自动出现在统一 /v1/models 中，并完全共用小锅饭的公网地址与成员饭票配额！
"@
Set-Content -LiteralPath (Join-Path $outDir '使用说明.txt') -Value $readme -Encoding UTF8

$exeInfo = Get-Item -LiteralPath $finalExe
Write-Host ("TACO_BUILD_OK: {0} ({1} bytes)" -f $exeInfo.FullName, $exeInfo.Length)
