@echo off
rem Khoi dong lai ban du phong: bam dup khi trang web khong mo duoc. Du lieu giu nguyen, che do giu nguyen.
setlocal
chcp 65001 >nul
cd /d "%~dp0"
fltmc >nul 2>&1
if not errorlevel 1 goto :start
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:start
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
set "PORT=8005"
for /f %%p in ('node local\check.mjs --port') do set "PORT=%%p"
echo Dang dung ban cu...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action stop -Port %PORT%
if errorlevel 1 goto :fail
echo Dang khoi dong...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action start -Port %PORT%
if errorlevel 1 goto :fail
echo.
echo DA CHAY LAI: http://localhost:%PORT%
pause
exit /b 0

:fail
echo.
echo KHONG KHOI DONG DUOC. Chup man hinh nay gui nguoi ho tro.
pause
exit /b 1
