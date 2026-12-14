<#
  ParkNet - Sunucu deploy betigi (bu sunucuda, YONETICI olarak calistirin)

  Kullanim:
    Sunucuya-Deploy.cmd                          (cift tik - yonetici yetkisi ister, tam deploy)
    .\deploy-server.ps1                          (tam deploy: git pull + yedek + backend + frontend)
    .\deploy-server.ps1 -SkipBackend             (sadece arayuz)
    .\deploy-server.ps1 -SkipFrontend            (sadece backend)
    .\deploy-server.ps1 -DesktopPackage D:\_upload   (desktop guncelleme paketlerini /updates'e koy)
    .\deploy-server.ps1 -SkipPull                (git pull yapmadan, mevcut koddan)
    .\deploy-server.ps1 -CleanupOnly             (sadece site kokundeki fazlaliklari arsive tasi)

  Akis:
    1. Repo'yu GitHub'dan ceker (git pull --ff-only)
    2. Frontend'i derler (backend durdurulmadan once - kesinti kisa olsun)
    3. Veritabani yedegi alir (pg_dump)
    4. Backend: pm2 stop -> yalniz calisma dosyalarini kopyalar (src, prisma, package*.json, web.config)
       -> npm ci -> prisma generate -> prisma migrate deploy -> pm2 restart
    5. Frontend: yalniz derlenmis dist -> backend\public  (/updates korunur)
    6. Saglik kontrolu
    7. Canli klasorde calisma icin gerekmeyen her sey (kaynak kopyalari, eski dosyalar) SILINMEZ,
       ArchiveDir altina tasinir (geri alinabilir).

  Canli klasor yapisi (yalniz bunlar kalir):
    <SiteDir>\web.config
    <SiteDir>\backend\  .env  web.config (IIS sitesi: tum istekleri Node'a yonlendirir)  package.json  package-lock.json
                        src\ (Node calistirir)  prisma\ (sema + migration)  node_modules\  public\ (arayuz + updates)  logs\
  Canlidaki .env, logs, public\updates ve yuklenen fotograflara (D:\parknet-uploads) DOKUNULMAZ.
#>
[CmdletBinding()]
param(
    [string]$SiteDir    = 'C:\inetpub\wwwroot\otopark.erzurum.bel.tr',
    [string]$Pm2App     = 'parknet-backend',
    [string]$BackupDir  = 'C:\Backups\PostgreSQL\parknet-deploy',
    [string]$ArchiveDir = 'C:\Backups\otopark-arsiv',
    [string]$PgBin      = 'C:\Program Files\PostgreSQL\18\bin',
    [string]$HealthUrl  = 'http://127.0.0.1:3000/api/health',
    [string]$DesktopPackage,          # desktop release.ps1 ciktisi (_upload klasoru)
    [switch]$SkipPull,
    [switch]$SkipBackup,
    [switch]$SkipBackend,
    [switch]$SkipFrontend,
    [switch]$CleanupOnly,             # yalniz site kokunu toparla (eski kodla da guvenli)
    [switch]$NoPm2,                   # pm2 komutlarini atla (test icin)
    [switch]$Yes                      # onay sorularini otomatik EVET kabul et
)

$ErrorActionPreference = 'Stop'
$Repo        = $PSScriptRoot
$LiveBackend = Join-Path $SiteDir 'backend'
$LivePublic  = Join-Path $LiveBackend 'public'
$Stamp       = Get-Date -Format 'yyyyMMdd-HHmmss'

# Canli klasorde kalmasi gerekenler (gerisi arsive tasinir)
$RootKeep    = @('backend', 'web.config')
$BackendKeep = @('.env', '.env.production', 'web.config', 'package.json', 'package-lock.json',
                 'src', 'prisma', 'node_modules', 'public', 'logs', 'uploads', 'backups')

function Step($m) { Write-Host ""; Write-Host "==> $m" -ForegroundColor Cyan }
function Info($m) { Write-Host "    $m" }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }

function Exec([string]$Exe, [string[]]$ArgList, [string]$Cwd) {
    Push-Location $Cwd
    # npm/git stderr'e uyari yazar; PowerShell 5.1 bunu (yonlendirilmisse) hataya cevirmesin - yalniz cikis koduna bakilir
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Exe @ArgList
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $prevEap; Pop-Location }
    if ($code -ne 0) { throw "'$Exe $($ArgList -join ' ')' basarisiz (cikis kodu $code)" }
}

# robocopy: kaynak -> hedef aynalama (/MIR). Haric tutulan klasor/dosyalar hedefte SILINMEZ.
function Mirror([string]$Src, [string]$Dst, [string[]]$ExcludeDirs = @(), [string[]]$ExcludeFiles = @(), [switch]$NoPurge) {
    $a = @($Src, $Dst, $(if ($NoPurge) { '/E' } else { '/MIR' }), '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2')
    if ($ExcludeDirs.Count)  { $a += '/XD'; $a += $ExcludeDirs }
    if ($ExcludeFiles.Count) { $a += '/XF'; $a += $ExcludeFiles }
    & robocopy @a | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy '$Src' -> '$Dst' basarisiz (kod $LASTEXITCODE)" }
    $global:LASTEXITCODE = 0
}

function Confirm-Continue([string]$Msg) {
    if ($Yes) { return }
    $r = Read-Host "$Msg  Devam icin EVET yazin"
    if ($r -ne 'EVET') { throw 'Kullanici iptal etti.' }
}

# Klasorde $Keep disindaki ogeleri arsive TASIR (silmez). Onay ister (-Yes ile sormaz).
function Move-ToArchive([string]$Dir, [string[]]$Keep, [string]$Label) {
    if (-not (Test-Path -LiteralPath $Dir)) { return }
    $extras = @(Get-ChildItem -LiteralPath $Dir -Force | Where-Object { $Keep -notcontains $_.Name })
    if (-not $extras.Count) { Info "${Label}: fazlalik yok"; return }
    Warn "${Label} klasorunde calisma icin gerekmeyen ogeler arsive TASINACAK (silinmez):"
    foreach ($e in $extras) { Info ('- ' + $e.Name + $(if ($e.PSIsContainer) { '\' } else { '' })) }
    $dest = Join-Path (Join-Path $ArchiveDir $Stamp) $Label
    Confirm-Continue "Arsive tasinsin mi? ($dest)"
    New-Item -ItemType Directory -Force $dest | Out-Null
    foreach ($e in $extras) { Move-Item -LiteralPath $e.FullName -Destination $dest -Force }
    Info "Arsive tasindi: $dest"
}

$logDir = Join-Path $Repo 'deploy-logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
Start-Transcript -Path (Join-Path $logDir "deploy-$Stamp.log") | Out-Null

$backendStopped = $false
$backupFile = $null
try {
    # ---------- 0. On kontroller ----------
    Step 'On kontroller'
    if (-not (Test-Path (Join-Path $LiveBackend '.env'))) { throw "Canli backend bulunamadi veya .env yok: $LiveBackend" }
    try {
        $probe = Join-Path $SiteDir ".deploy-yazma-testi-$Stamp"
        Set-Content -Path $probe -Value 'x'; Remove-Item $probe -Force
    } catch { throw "Canli klasore yazilamiyor ($SiteDir). Betigi YONETICI olarak calistirin (Sunucuya-Deploy.cmd)." }
    foreach ($t in @('git', 'node', 'npm', 'robocopy')) {
        if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "'$t' bulunamadi (PATH)." }
    }
    if (-not $NoPm2 -and -not $SkipBackend -and -not $CleanupOnly -and -not (Get-Command pm2 -ErrorAction SilentlyContinue)) { throw "'pm2' bulunamadi." }
    Info "Repo : $Repo"
    Info "Canli: $SiteDir"

    if ($CleanupOnly) {
        Step 'Site koku toparlaniyor (kaynak kopyalari ve eski dosyalar arsive)'
        Move-ToArchive $SiteDir $RootKeep 'site-koku'
        Write-Host ""
        Write-Host "==================== TOPARLAMA TAMAM ====================" -ForegroundColor Green
        Stop-Transcript | Out-Null
        exit 0
    }

    # ---------- 1. Git pull ----------
    if (-not $SkipPull) {
        Step 'GitHub''dan son kod cekiliyor'
        # Yalniz takip edilen dosyalardaki degisiklikler engeller (takip edilmeyen dosyalar pull'u etkilemez)
        $dirty = git -C $Repo status --porcelain --untracked-files=no
        if ($dirty) {
            Warn 'Bu sunucudaki repo klasorunde commitlenmemis degisiklik var:'
            $dirty | ForEach-Object { Info $_ }
            throw 'Sunucudaki kopyada dogrudan duzenleme yapmayin; degisiklikleri commitleyin/geri alin ve tekrar deneyin.'
        }
        Exec git @('-C', $Repo, 'pull', '--ff-only') $Repo
    }
    $commit = (git -C $Repo log -1 --format='%h %s')
    Info "Deploy edilecek surum: $commit"

    # ---------- 2. Yeni migration var mi? ----------
    if (-not $SkipBackend) {
        $repoMig = @(Get-ChildItem (Join-Path $Repo 'backend\prisma\migrations') -Directory | ForEach-Object Name)
        $liveMigDir = Join-Path $LiveBackend 'prisma\migrations'
        $liveMig = @(if (Test-Path $liveMigDir) { Get-ChildItem $liveMigDir -Directory | ForEach-Object Name })
        $newMigrations = @($repoMig | Where-Object { $liveMig -notcontains $_ })
        if ($newMigrations.Count) {
            Warn 'Veritabanina uygulanacak YENI migration(lar):'
            $newMigrations | ForEach-Object { Info "- $_" }
            Warn 'Migration veritabaninda geri alinamaz degisiklik yapabilir. Oncesinde otomatik yedek alinacak.'
            Warn 'Ilk kez uygulanan surumlerde DEPLOY.md''deki siraya uyun (ornegin once desktop guncellemesi).'
            Confirm-Continue 'Migration uygulansin mi?'
        }
    }

    # ---------- 3. Frontend derle (backend durmadan once) ----------
    $dist = Join-Path $Repo 'frontend\dist'
    if (-not $SkipFrontend) {
        Step 'Frontend derleniyor'
        Exec npm @('ci', '--no-audit', '--no-fund') (Join-Path $Repo 'frontend')
        Exec npm @('run', 'build') (Join-Path $Repo 'frontend')
        if (-not (Test-Path (Join-Path $dist 'index.html'))) { throw 'Frontend build ciktisi (dist\index.html) yok.' }
    }

    # ---------- 4. Veritabani yedegi ----------
    if (-not $SkipBackend -and -not $SkipBackup) {
        Step 'Veritabani yedegi aliniyor (pg_dump)'
        $line = Get-Content (Join-Path $LiveBackend '.env') | Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } | Select-Object -First 1
        if (-not $line) { throw '.env icinde DATABASE_URL yok.' }
        $dbUrl = ($line -replace '^\s*DATABASE_URL\s*=\s*', '').Trim().Trim('"').Trim("'")
        $dbUrl = ($dbUrl -split '\?')[0]   # prisma'ya ozel ?schema= gibi parametreler pg_dump'ta gecersiz
        New-Item -ItemType Directory -Force $BackupDir | Out-Null
        $backupFile = Join-Path $BackupDir "parknet-$Stamp.dump"
        try { Exec (Join-Path $PgBin 'pg_dump.exe') @('-Fc', '-f', $backupFile, "--dbname=$dbUrl") $Repo }
        catch { throw 'pg_dump basarisiz - deploy durduruldu (hicbir sey degistirilmedi).' }
        Info ("Yedek: {0} ({1:N1} MB)" -f $backupFile, ((Get-Item $backupFile).Length / 1MB))
    }

    # ---------- 5. Backend ----------
    if (-not $SkipBackend) {
        Step 'Backend guncelleniyor'
        if (-not $NoPm2) {
            Exec pm2 @('stop', $Pm2App) $LiveBackend
            $backendStopped = $true
            Info "pm2 '$Pm2App' durduruldu"
        }
        # Yalniz calisma icin gerekenler kopyalanir (test/seed/dokuman/Docker dosyalari canliya gitmez)
        Mirror (Join-Path $Repo 'backend\src')    (Join-Path $LiveBackend 'src')
        Mirror (Join-Path $Repo 'backend\prisma') (Join-Path $LiveBackend 'prisma')
        foreach ($f in @('package.json', 'package-lock.json', 'web.config')) {
            Copy-Item (Join-Path $Repo "backend\$f") (Join-Path $LiveBackend $f) -Force
        }
        Info 'Kod kopyalandi (src, prisma, package*.json, web.config)'
        Exec npm @('ci', '--no-audit', '--no-fund') $LiveBackend      # prisma CLI devDependency - dev paketleri de kurulur
        Exec npx @('prisma', 'generate') $LiveBackend
        Exec npx @('prisma', 'migrate', 'deploy') $LiveBackend
        if (-not $NoPm2) {
            Exec pm2 @('restart', $Pm2App, '--update-env') $LiveBackend
            Exec pm2 @('save') $LiveBackend
            $backendStopped = $false
            Info "pm2 '$Pm2App' yeniden baslatildi"
        }
    }

    # ---------- 6. Frontend yayinla ----------
    if (-not $SkipFrontend) {
        Step 'Arayuz yayinlaniyor (backend\public)'
        # Build'de olmayan ust seviye ogeler (eski sayfalar, yedekler) silinmez, arsive tasinir
        $publicKeep = @(Get-ChildItem $dist -Force | ForEach-Object Name) + @('updates')
        Move-ToArchive $LivePublic $publicKeep 'backend-public'
        # Once yeni dosyalar eklenir, sonra eskiler temizlenir (acik sayfalar kirilmasin)
        Mirror $dist $LivePublic -NoPurge
        Mirror $dist $LivePublic -ExcludeDirs @('updates')
        Info 'Arayuz guncellendi (/updates korundu)'
    }

    # ---------- 7. Desktop guncelleme paketi ----------
    if ($DesktopPackage) {
        Step 'Desktop guncelleme paketleri /updates klasorune kopyalaniyor'
        if (-not (Test-Path (Join-Path $DesktopPackage 'releases.win.json'))) { throw "Gecersiz paket klasoru (releases.win.json yok): $DesktopPackage" }
        $updates = Join-Path $LivePublic 'updates'
        Mirror $DesktopPackage $updates -NoPurge     # eski delta'lar silinmez (guncelleme zinciri)
        Get-ChildItem $DesktopPackage | ForEach-Object { Info "+ $($_.Name)" }
    }

    # ---------- 8. Saglik kontrolu ----------
    if (-not $SkipBackend -and -not $NoPm2) {
        Step 'Saglik kontrolu'
        $ok = $false
        for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
            Start-Sleep -Seconds 2
            try { $ok = ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 $HealthUrl).StatusCode -eq 200) } catch { }
        }
        if (-not $ok) {
            try { Exec pm2 @('logs', $Pm2App, '--lines', '40', '--nostream') $LiveBackend } catch { }
            throw "Backend $HealthUrl adresinde yanit vermiyor. Yukaridaki loglari inceleyin."
        }
        Info 'Backend calisiyor'
    }

    # ---------- 9. Canli klasoru toparla ----------
    Step 'Canli klasor toparlaniyor'
    Move-ToArchive $SiteDir $RootKeep 'site-koku'
    # backend icindeki eski kod artiklari yalniz yeni backend kurulduktan sonra (eski kod bazilarini okuyordu)
    if (-not $SkipBackend) { Move-ToArchive $LiveBackend $BackendKeep 'backend' }

    Write-Host ""
    Write-Host "==================== DEPLOY TAMAM ====================" -ForegroundColor Green
    Info "Surum : $commit"
    if ($backupFile) { Info "Yedek : $backupFile" }
    Write-Host "======================================================" -ForegroundColor Green
}
catch {
    Write-Host ""
    Write-Host "!!!!!!!!!!!!!!!!!!!! DEPLOY BASARISIZ !!!!!!!!!!!!!!!!!!!!" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    if ($backendStopped) {
        Warn "Backend ('$Pm2App') su an DURDURULMUS durumda."
        Warn 'Sorunu giderip betigi tekrar calistirin, ya da onceki surume donun:'
        Info "  git -C `"$Repo`" log --oneline -5            (onceki commit'i bulun)"
        Info "  git -C `"$Repo`" checkout <onceki-commit>    ; .\deploy-server.ps1 -SkipPull -SkipBackup"
        if ($backupFile) {
            Info '  Veritabani da geri donulecekse (migration uygulandiysa):'
            Info "  & `"$PgBin\pg_restore.exe`" --clean --if-exists --dbname=<DATABASE_URL> `"$backupFile`""
        }
    }
    Stop-Transcript | Out-Null
    exit 1
}
Stop-Transcript | Out-Null
