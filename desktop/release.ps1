# ParkNet Desktop - yeni surum uret (bump + publish + vpk pack + delta)
# Kullanim:  .\release.ps1 0.1.22    (veya cift tik: Yeni-Surum.cmd -> surumu sorar)
# Sonuc:     releases\         -> yeni full+delta nupkg, releases.win.json, versiyonlu Setup.exe
#            releases\_upload\ -> sunucuya (/updates/) RDP ile kopyalanacak dosyalar
#
# ON KOSUL (tek sefer):  dotnet tool install -g vpk --version 1.2.0
# DELTA icin: 'releases\' klasorunu SILME - onceki *-full.nupkg orada olmali.

param([string]$Version)

$ErrorActionPreference = "Stop"
$root        = $PSScriptRoot
$csproj      = Join-Path $root "src\ParkNetDesktop.App\ParkNetDesktop.App.csproj"
$publishDir  = Join-Path $root "publish\app"
$releasesDir = Join-Path $root "releases"
$icon        = Join-Path $root "src\ParkNetDesktop.App\parknet.ico"

# Surum verilmediyse (cift tik): mevcut surumden sonraki patch onerilir, sorulur.
if (-not $Version) {
    $cur = [regex]::Match((Get-Content $csproj -Raw), '<Version>([^<]*)</Version>').Groups[1].Value
    $p = $cur.Split('.')
    $suggest = '{0}.{1}.{2}' -f $p[0], $p[1], ([int]$p[2] + 1)
    $inp = Read-Host "Yeni surum gir (Enter = $suggest)"
    $Version = if ([string]::IsNullOrWhiteSpace($inp)) { $suggest } else { $inp.Trim() }
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    Write-Host "Gecersiz surum: $Version  (ornek: 0.1.22)" -ForegroundColor Red
    exit 1
}

# vpk yolu
$vpk = (Get-Command vpk -ErrorAction SilentlyContinue).Source
if (-not $vpk) { $vpk = Join-Path $env:USERPROFILE ".dotnet\tools\vpk.exe" }
if (-not (Test-Path $vpk)) { throw "vpk bulunamadi. Kur:  dotnet tool install -g vpk --version 1.2.0" }

Write-Host "==> Surum $Version ayarlaniyor (csproj)..." -ForegroundColor Cyan
$xml = [System.IO.File]::ReadAllText($csproj)   # UTF-8 oku (Get-Content ANSI okuyup Turkce yorumu bozuyordu)
$xml = [regex]::Replace($xml, '<Version>[^<]*</Version>', "<Version>$Version</Version>", 1)
[System.IO.File]::WriteAllText($csproj, $xml)

Write-Host "==> Publish (self-contained win-x64)..." -ForegroundColor Cyan
if (Test-Path $publishDir) { Remove-Item $publishDir -Recurse -Force }
$objDir = Join-Path (Split-Path $csproj -Parent) "obj"
if (Test-Path $objDir) { Remove-Item $objDir -Recurse -Force }   # temiz restore -> NETSDK1047 (RID karisik gecmis) onlenir
dotnet publish $csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o $publishDir
if ($LASTEXITCODE -ne 0) { throw "Publish basarisiz" }

$prevFulls = Get-ChildItem $releasesDir -Filter "*-full.nupkg" -ErrorAction SilentlyContinue
if (-not $prevFulls) {
    Write-Host "!! releases klasoru bos - bu surum icin DELTA uretilemez (sadece full). Onceki full nupkg gerekli." -ForegroundColor Yellow
}

Write-Host "==> vpk pack $Version..." -ForegroundColor Cyan
& $vpk pack --packId ParkNetDesktop --packVersion $Version --packDir $publishDir --mainExe ParkNetDesktop.exe --packTitle "ParkNet Desktop" --packAuthors "ParkNet" --icon $icon -o $releasesDir
if ($LASTEXITCODE -ne 0) { throw "vpk pack basarisiz" }

Copy-Item (Join-Path $releasesDir "ParkNetDesktop-win-Setup.exe") (Join-Path $releasesDir "ParkNetDesktop-$Version-Setup.exe") -Force

# Yuklenecek dosyalari temiz klasore stage'le (RDP ile tek seferde kopyalamak icin)
$uploadDir = Join-Path $releasesDir "_upload"
if (Test-Path $uploadDir) { Remove-Item $uploadDir -Recurse -Force }
New-Item -ItemType Directory -Path $uploadDir | Out-Null
# Feed dosyalari + TUM delta'lar (tam zincir). Full (169MB) YUKLENMEZ:
# Velopack, client'in kurulu surumunden hedefe kadar ardisik delta'lari indirip full'u YERELDE
# yeniden kurar (full indirmesine gerek yok). Tek sart: zincirde BOSLUK olmamasi - bir ara delta
# eksikse Velopack full'e duser ve 404 alir. Bu yuzden her release'te TUM delta'lar stage'lenir
# (her biri ~birkac MB; toplam yine de tek full'den cok kucuk).
# Yeni PC ilk kurulumu: Setup.exe (asagida) - nupkg full sunucuda gerekmez.
foreach ($f in @("releases.win.json", "assets.win.json", "RELEASES")) {
    $src = Join-Path $releasesDir $f
    if (Test-Path $src) { Copy-Item $src $uploadDir -Force }
}
Get-ChildItem $releasesDir -Filter "*-delta.nupkg" | Copy-Item -Destination $uploadDir -Force
# Ilk kurulum installer'ini da ayni klasore koy (yeni PC'ye kurmak / elde tutmak icin)
$setup = Join-Path $releasesDir "ParkNetDesktop-$Version-Setup.exe"
if (Test-Path $setup) { Copy-Item $setup $uploadDir -Force }

$staged = Get-ChildItem $uploadDir
$stagedMB = [math]::Round(($staged | Measure-Object Length -Sum).Sum / 1MB, 2)

Write-Host ""
Write-Host "==================== TAMAM: $Version ====================" -ForegroundColor Green
Write-Host "Yuklenecek dosyalar hazir ($stagedMB MB):" -ForegroundColor Green
$staged | ForEach-Object { Write-Host ("   - " + $_.Name) }
Write-Host ""
Write-Host "OTO-GUNCELLEME (mevcut kurulumlar):" -ForegroundColor Cyan
Write-Host "  _upload\ icindeki HER SEYI sunucuda /updates/ icine kopyala (uzerine yaz):"
Write-Host "    releases.win.json, assets.win.json, RELEASES + TUM *-delta.nupkg (zincir tam olmali)"
Write-Host "    (169MB full YUKLENMEZ - Velopack delta'lari zincirleyip full'u yerelde kurar)"
Write-Host ""
Write-Host "ILK KURULUM (yeni PC):" -ForegroundColor Cyan
Write-Host "  ParkNetDesktop-$Version-Setup.exe  (ayni klasorde, cift tikla kur)"
Write-Host ""
Write-Host "Klasor:  $uploadDir"
Write-Host "========================================================="

Start-Process explorer.exe $uploadDir
