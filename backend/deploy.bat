@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

REM ============================================================
REM  ParkNet - IIS Deploy Script (Windows Server)
REM  Dosyalari sunucuya kopyala, sonra bu bat dosyasini calistir.
REM ============================================================

REM --- AYARLAR ---
set PROJECT_DIR=C:\inetpub\wwwroot\parkNet
set BACKEND_DIR=%PROJECT_DIR%\backend
set FRONTEND_DIR=%PROJECT_DIR%\frontend
set IIS_SITE_DIR=%PROJECT_DIR%
set NODE_PORT=3000
set PM2_APP_NAME=parknet-backend

echo.
echo ============================================================
echo   ParkNet IIS Deploy Script
echo ============================================================
echo.

REM --- 1. Kontroller ---
echo [1/7] Kontroller yapiliyor...

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo HATA: Node.js bulunamadi! https://nodejs.org adresinden yukleyin.
    pause
    exit /b 1
)

if not exist "%BACKEND_DIR%\package.json" (
    echo HATA: %BACKEND_DIR%\package.json bulunamadi!
    echo Proje dosyalarini kopyaladiginizdan emin olun.
    pause
    exit /b 1
)

if not exist "%BACKEND_DIR%\.env" (
    echo HATA: %BACKEND_DIR%\.env dosyasi bulunamadi!
    echo .env dosyasini backend klasorune koyun.
    pause
    exit /b 1
)

echo   Node.js: OK
for /f "tokens=*" %%i in ('node -v') do echo   Versiyon: %%i
echo.

REM --- 2. PM2 kurulumu ---
echo [2/7] PM2 kontrol ediliyor...
where pm2 >nul 2>&1
if %errorlevel% neq 0 (
    echo   PM2 kuruluyor...
    call npm install -g pm2
    call npm install -g pm2-windows-startup
)
echo   PM2: OK
echo.

REM --- 2.5 Backend durdur (DLL kilit sorunu icin) ---
echo [2.5] Calisan backend durduruluyor...
call pm2 stop %PM2_APP_NAME% >nul 2>&1
echo   Backend durduruldu.
echo.

REM --- 3. Backend bagimliliklari ---
echo [3/7] Backend bagimliliklari yukleniyor...
cd /d "%BACKEND_DIR%"
call npm ci --omit=dev
if %errorlevel% neq 0 (
    echo UYARI: npm ci basarisiz, npm install deneniyor...
    call npm install --omit=dev
)
echo.

REM --- 4. Prisma generate + migrate ---
echo [4/7] Prisma client olusturuluyor ve migration calistiriliyor...
cd /d "%BACKEND_DIR%"
call npx prisma generate
if %errorlevel% neq 0 (
    echo HATA: Prisma generate basarisiz!
    pause
    exit /b 1
)
call npx prisma migrate deploy
if %errorlevel% neq 0 (
    echo UYARI: Migration basarisiz olabilir. .env dosyasindaki DATABASE_URL kontrol edin.
)
echo.

REM --- 5. Frontend build ---
echo [5/7] Frontend derleniyor...
cd /d "%FRONTEND_DIR%"
call npm ci
call npm run build
if %errorlevel% neq 0 (
    echo HATA: Frontend build basarisiz!
    pause
    exit /b 1
)
echo.

REM --- 6. Frontend dosyalarini IIS dizinine kopyala ---
echo [6/7] Frontend dosyalari IIS dizinine kopyalaniyor...

if not exist "%IIS_SITE_DIR%" mkdir "%IIS_SITE_DIR%"

for %%f in ("%IIS_SITE_DIR%\*.html" "%IIS_SITE_DIR%\*.js" "%IIS_SITE_DIR%\*.css" "%IIS_SITE_DIR%\*.svg" "%IIS_SITE_DIR%\*.png" "%IIS_SITE_DIR%\*.ico") do del /q "%%f" 2>nul
if exist "%IIS_SITE_DIR%\assets" rmdir /s /q "%IIS_SITE_DIR%\assets"

xcopy /s /e /y "%FRONTEND_DIR%\dist\*" "%IIS_SITE_DIR%\" >nul

if exist "%BACKEND_DIR%\public\web.config" (
    copy /y "%BACKEND_DIR%\public\web.config" "%IIS_SITE_DIR%\web.config" >nul
    echo   web.config kopyalandi.
)

REM Sozlesme ve politika sayfalarini kopyala
for %%f in ("%BACKEND_DIR%\public\mesafeli-satis-sozlesmesi.html" "%BACKEND_DIR%\public\iptal-ve-iade.html" "%BACKEND_DIR%\public\gizlilik-ve-guvenlik-politikasi.html" "%BACKEND_DIR%\public\odeme-bilgilendirme.html" "%BACKEND_DIR%\public\ebb-logo.png") do (
    if exist "%%f" copy /y "%%f" "%IIS_SITE_DIR%\" >nul
)
echo   Sozlesme sayfalari kopyalandi.
echo.

REM --- 7. Backend PM2 ile baslat ---
echo [7/7] Backend PM2 ile baslatiliyor...
cd /d "%BACKEND_DIR%"

call pm2 delete %PM2_APP_NAME% >nul 2>&1
call pm2 start src/server.js --name %PM2_APP_NAME% --env production
call pm2 save
call pm2-startup install >nul 2>&1

echo.
echo ============================================================
echo   Deploy tamamlandi!
echo ============================================================
echo.
echo   Frontend : %IIS_SITE_DIR%
echo   Backend  : PM2 uzerinde "%PM2_APP_NAME%" (port %NODE_PORT%)
echo.
echo   PM2 komutlari:
echo     pm2 status
echo     pm2 logs
echo     pm2 restart %PM2_APP_NAME%
echo     pm2 stop %PM2_APP_NAME%
echo.
pause
