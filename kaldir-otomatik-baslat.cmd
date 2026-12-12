@echo off
rem Otomatik baslatmayi kaldirir (Baslangic kisayolu + varsa zamanlanmis gorev).
setlocal
set "LNKC=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DMO Sarf Istek.lnk"
set "GOREV=DMO Sarf Istek Veri Sunucusu"

echo.
if exist "%LNKC%" (
  del /f /q "%LNKC%"
  if exist "%LNKC%" (
    echo   Baslangic kisayolu silinemedi.
  ) else (
    echo   Baslangic kisayolu kaldirildi.
  )
) else (
  echo   Baslangic kisayolu zaten yok.
)

schtasks /query /tn "%GOREV%" >nul 2>nul
if not errorlevel 1 (
  schtasks /delete /tn "%GOREV%" /f >nul 2>nul
  echo   Zamanlanmis gorev kaldirildi.
)

echo.
echo   Otomatik baslatma kapatildi.
echo   (Calisan sunucu varsa pencereyi elle kapatin.)
echo.
pause
exit /b 0
