# ParkNet Desktop - yeni surum uret (bump + publish + vpk pack + delta)
# Kullanim:  .\release.ps1 0.1.60    (veya cift tik: Yeni-Surum.cmd -> surumu sorar)
# Sonuc:     releases\         -> yeni full(+delta) nupkg, releases.win.json, versiyonlu Setup.exe
#            releases\_upload\ -> sunucuya yuklenecek dosyalar
#
# ON KOSUL (tek sefer):
#   - .NET 8 SDK  ve  vpk:  dotnet tool install -g vpk --version 1.2.0
#   - src\ParkNetDesktop.App\appsettings.json  (GERCEK ayarlar; repoda YOKTUR - sunucudaki repo kopyasindan
#     guvenli bir yolla alin. Sablon: appsettings.example.json)
#
# DELTA: 'releases\' klasorunu SILMEYIN - onceki surumun *-full.nupkg dosyasi orada olmali.
#        Yoksa (ornegin baska bir PC'de ilk kez surum cikariliyorsa) delta uretilemez; bu durumda
#        full paket de _upload'a konur ve sube PC'leri guncellemeyi full olarak indirir.
#
# SUNUCUYA YUKLEME: _upload klasorunu sunucuya kopyalayin, sunucuda (yonetici):
#        .\deploy-server.ps1 -SkipBackend -SkipFrontend -DesktopPackage <_upload klasoru>
# SONRA: csproj'daki surum degisti -> git commit + push yapin.

param([string]$Version)

$ErrorActionPreference = "Stop"
$root        = $PSScriptRoot
$csproj      = Join-Path $root "src\ParkNetDesktop.App\ParkNetDesktop.App.csproj"
$appsettings = Join-Path $root "src\ParkNetDesktop.App\appsettings.json"
$publishDir  = Join-Path $root "publish\app"
$releasesDir = Join-Path $root "releases"
$icon        = Join-Path $root "src\ParkNetDesktop.App\parknet.ico"

# Gercek ayar dosyasi kontrolu - yoksa/sablon degerdeyse paket sube PC'lerinde sunucuya baglanamaz
if (-not (Test-Path $appsettings)) {
    throw "appsettings.json yok: $appsettings`nappsettings.example.json'dan kopyalayip gercek degerleri girin (sunucudaki repo kopyasinda mevcut)."
}
$cfg = Get-Content $appsettings -Raw -Encoding UTF8 | ConvertFrom-Json
$syncKey = "$($cfg.Cloud.SyncApiKey)"
if ($syncKey.Length -lt 20 -or $syncKey -match '\s|SYNC_API_KEY') {
    throw "appsettings.json icindeki Cloud:SyncApiKey gercek deger degil (backend .env SYNC_API_KEY ile ayni olmali)."
}

# Surum verilmediyse (cift tik): mevcut surumden sonraki patch onerilir, sorulur.
if (-not $Version) {
    $cur = [regex]::Match((Get-Content $csproj -Raw), '<Version>([^<]*)</Version>').Groups[1].Value
    $p = $cur.Split('.')
    $suggest = '{0}.{1}.{2}' -f $p[0], $p[1], ([int]$p[2] + 1)
    $inp = Read-Host "Yeni surum gir (Enter = $suggest)"
    $Version = if ([string]::IsNullOrWhiteSpace($inp)) { $suggest } else { $inp.Trim() }
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    Write-Host "Gecersiz surum: $Version  (ornek: 0.1.60)" -ForegroundColor Red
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

# Paket SUBESIZ cikar: yeni PC'de ilk acilista sube kurulum sihirbazi (Admin sifresi -> sube secimi) calisir.
# Gelistirme PC'sindeki appsettings.json'da sube/kapi tanimli olsa bile pakete girmez.
# (Kurulu PC'ler etkilenmez: onlarin ayari %APPDATA%'dadir, guncelleme ile degismez.)
$pubSettings = Join-Path $publishDir "appsettings.json"
$pubCfg = Get-Content $pubSettings -Raw -Encoding UTF8 | ConvertFrom-Json
$pubCfg.Branches = @()
if ($pubCfg.Gate) { $pubCfg.Gate.Id = ""; $pubCfg.Gate.Name = ""; $pubCfg.Gate.CameraIps = @() }
[System.IO.File]::WriteAllText($pubSettings, ($pubCfg | ConvertTo-Json -Depth 10))

$prevFulls = @(Get-ChildItem $releasesDir -Filter "*-full.nupkg" -ErrorAction SilentlyContinue)
if (-not $prevFulls) {
    Write-Host "!! releases klasorunde onceki full paket yok - DELTA uretilemez. Full paket de yuklemeye eklenecek." -ForegroundColor Yellow
}

Write-Host "==> vpk pack $Version..." -ForegroundColor Cyan
& $vpk pack --packId ParkNetDesktop --packVersion $Version --packDir $publishDir --mainExe ParkNetDesktop.exe --packTitle "ParkNet Desktop" --packAuthors "ParkNet" --icon $icon -o $releasesDir
if ($LASTEXITCODE -ne 0) { throw "vpk pack basarisiz" }

Copy-Item (Join-Path $releasesDir "ParkNetDesktop-win-Setup.exe") (Join-Path $releasesDir "ParkNetDesktop-$Version-Setup.exe") -Force

# Yuklenecek dosyalari temiz klasore stage'le
$uploadDir = Join-Path $releasesDir "_upload"
if (Test-Path $uploadDir) { Remove-Item $uploadDir -Recurse -Force }
New-Item -ItemType Directory -Path $uploadDir | Out-Null
# Feed dosyalari + TUM delta'lar (tam zincir). Velopack, istemcinin kurulu surumunden hedefe kadar
# ardisik delta'lari indirip full'u YERELDE kurar. Zincirde bosluk varsa (onceki full yoktu, ara delta eksik)
# istemci full pakete duser - bu durumda full paket de yuklenir.
foreach ($f in @("releases.win.json", "assets.win.json", "RELEASES")) {
    $src = Join-Path $releasesDir $f
    if (Test-Path $src) { Copy-Item $src $uploadDir -Force }
}
Get-ChildItem $releasesDir -Filter "*-delta.nupkg" | Copy-Item -Destination $uploadDir -Force
$newFull = Join-Path $releasesDir "ParkNetDesktop-$Version-full.nupkg"
$fullIncluded = $false
if (-not $prevFulls -and (Test-Path $newFull)) {
    Copy-Item $newFull $uploadDir -Force
    $fullIncluded = $true
}
# Ilk kurulum installer'i (yeni PC'ye kurmak / elde tutmak icin)
$setup = Join-Path $releasesDir "ParkNetDesktop-$Version-Setup.exe"
if (Test-Path $setup) { Copy-Item $setup $uploadDir -Force }

$staged = Get-ChildItem $uploadDir
$stagedMB = [math]::Round(($staged | Measure-Object Length -Sum).Sum / 1MB, 2)

Write-Host ""
Write-Host "==================== TAMAM: $Version ====================" -ForegroundColor Green
Write-Host "Yuklenecek dosyalar hazir ($stagedMB MB):" -ForegroundColor Green
$staged | ForEach-Object { Write-Host ("   - " + $_.Name) }
if ($fullIncluded) {
    Write-Host "   (onceki surumun full paketi olmadigi icin full paket de eklendi - istemciler full indirecek)" -ForegroundColor Yellow
}
Write-Host ""
Write-Host "SUNUCUYA YUKLEME:" -ForegroundColor Cyan
Write-Host "  1) Bu klasoru sunucuya kopyalayin:  $uploadDir"
Write-Host "  2) Sunucuda (yonetici PowerShell, repo klasorunde):"
Write-Host "       .\deploy-server.ps1 -SkipBackend -SkipFrontend -DesktopPackage <kopyaladiginiz klasor>"
Write-Host ""
Write-Host "UNUTMAYIN: csproj surumu $Version oldu -> git commit + push" -ForegroundColor Yellow
Write-Host "ILK KURULUM (yeni sube PC): ParkNetDesktop-$Version-Setup.exe"
Write-Host "========================================================="

Start-Process explorer.exe $uploadDir
