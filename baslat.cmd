@echo off
rem ============================================================
rem  DMO Sarf Istek - Veri Sunucusu (cift tiklayarak baslatin)
rem  Ayarlar: dmo-ayarlar.txt  (veri klasoru + port)
rem  Bu dosyada degisiklik gerekmez.
rem ============================================================
setlocal
cd /d "%~dp0"
title DMO Sarf Istek - Veri Sunucusu

where node >nul 2>nul
if errorlevel 1 goto nonode

node veri-sunucu.js
set KOD=%ERRORLEVEL%

echo.
echo   ------------------------------------------------------
if not "%KOD%"=="0" echo   Sunucu kapandi (kod %KOD%) - yukaridaki mesaji okuyun.
if "%KOD%"=="0" echo   Sunucu kapatildi.
echo   Bu pencereyi KAPATMAYIN - servisler buradan baglanir.
echo   ------------------------------------------------------
echo.
pause
exit /b %KOD%

:nonode
echo.
echo   ======================================================
echo    HATA: Node.js kurulu degil / Node.js not found
echo   ======================================================
echo.
echo    https://nodejs.org  adresinden LTS surumu kurun,
echo    kurulumdan sonra bu dosyayi tekrar cift tiklayin.
echo.
pause
exit /b 1
