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
echo  Dosyalari RDP ile sunucudaki /updates/
echo  klasorune kopyala-yapistir (uzerine yaz).
echo ============================================
pause
