@echo off
setlocal enabledelayedexpansion

REM ============================================================
REM  ParkNet Desktop - URL ACL Setup
REM ============================================================
REM  Hikvision callback HttpListener'in "+" (wildcard) ile
REM  dinleyebilmesi icin Windows URL ACL rezervasyonu yapar.
REM  Bir kerelik admin yetkisi ile calistirilmasi gerekir.
REM  Bundan sonra uygulama normal kullanici olarak calisir.
REM ============================================================

REM --- Admin kontrolu + self-elevate ---
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo Admin yetkisi gerekli. UAC penceresi acilacak...
    powershell -NoProfile -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

REM --- Port'u appsettings.json'dan oku (yoksa 3001) ---
set "CONFIG=%~dp0src\ParkNetDesktop.App\appsettings.json"
set "PORT=3001"
if exist "%CONFIG%" (
    for /f "delims=" %%P in ('powershell -NoProfile -Command "try { (Get-Content '%CONFIG%' -Raw ^| ConvertFrom-Json).LocalServer.Port } catch { 3001 }"') do set "PORT=%%P"
)
set "USR=%USERDOMAIN%\%USERNAME%"

echo ============================================================
echo  ParkNet Desktop - URL ACL Setup
echo ============================================================
echo  Kullanici : %USR%
echo  Port      : %PORT%
echo  Config    : %CONFIG%
echo ============================================================
echo.

call :REGISTER "http://+:%PORT%/hikvision/anpr-event/"
call :REGISTER "http://+:%PORT%/api/hikvision/anpr-event/"

echo.
echo ============================================================
echo  Tamamlandi.
echo  ParkNet Desktop'i normal kullanici olarak baslatabilirsin.
echo ============================================================
echo.
pause
exit /b 0

:REGISTER
set "URL=%~1"
echo [*] URL ACL ekleniyor: %URL%
netsh http delete urlacl url=%URL% >nul 2>&1
netsh http add urlacl url=%URL% user="%USR%"
if %errorLevel% neq 0 (
    echo     HATA: URL ACL eklenemedi.
) else (
    echo     OK
)
echo.
exit /b 0
