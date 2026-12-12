@echo off
rem ============================================================
rem  DMO Sarf Istek - otomatik baslatma kurulumu
rem  Bu kullanici oturum acinca sunucuyu kendiliginden baslatir.
rem  YONETICI HAKKI GEREKMEZ.
rem  Kaldirmak icin: kaldir-otomatik-baslat.cmd
rem ============================================================
setlocal
cd /d "%~dp0"

echo.
echo   Otomatik baslatma kuruluyor...
echo   Hedef: "%~dp0baslat.cmd"
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command "$b=[char]92; $ws=New-Object -ComObject WScript.Shell; $lnk=$ws.CreateShortcut([Environment]::GetFolderPath('Startup')+$b+'DMO Sarf Istek.lnk'); $lnk.TargetPath='%~dp0baslat.cmd'; $lnk.WorkingDirectory='%~dp0'; $lnk.WindowStyle=1; $lnk.Description='DMO Sarf Istek - Veri Sunucusu'; $lnk.Save()"

if errorlevel 1 (
  echo   KURULAMADI. Bu dosyayi yonetici olarak calistirmayi deneyin.
  pause
  exit /b 1
)

if not exist "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DMO Sarf Istek.lnk" (
  echo   KURULAMADI: kisayol olusmadi.
  pause
  exit /b 1
)

echo   ======================================================
echo    Tamam. Bu kullanici oturum actiginda sunucu
echo    kendiliginden baslar.
echo   ======================================================
echo.
echo   Kaldirmak icin: kaldir-otomatik-baslat.cmd
echo.
pause
exit /b 0
