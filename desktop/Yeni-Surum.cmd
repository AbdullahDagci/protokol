@echo off
title ParkNet Desktop - Yeni Surum Cikar
cd /d "%~dp0"
echo ============================================
echo   ParkNet Desktop - Yeni Surum Cikar
echo ============================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0release.ps1"
echo.
echo ============================================
echo  Bitti. _upload klasoru acildi.
echo  1) _upload klasorunu sunucuya kopyalayin
echo  2) Sunucuda yonetici PowerShell, repo klasorunde:
echo     .\deploy-server.ps1 -SkipBackend -SkipFrontend -DesktopPackage ^<klasor^>
echo  3) csproj surumu degisti: git commit + push
echo ============================================
pause
