@echo off
title ParkNet - Sunucuya Deploy
cd /d "%~dp0"

REM Yonetici yetkisi yoksa kendini yonetici olarak yeniden baslat (canli IIS klasorune yazmak icin gerekli)
net session >nul 2>&1
if %errorlevel% neq 0 (
    if "%~1"=="" (
        powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    ) else (
        powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs"
    )
    exit /b
)

echo ============================================
echo   ParkNet - Sunucuya Deploy
echo   (git pull + yedek + backend + arayuz)
echo ============================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-server.ps1" %*
echo.
pause
