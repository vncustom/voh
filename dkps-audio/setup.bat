@echo off
rem ============================================================
rem  CAI DAT BAN DU PHONG DANG KY PHAT SONG AUDIO (may 10.1.1.211)
rem  Bam dup file nay. Chay lai nhieu lan duoc, cung dung de cap nhat ban moi.
rem
rem  setup.bat            cai day du (tu xin quyen Administrator)
rem  setup.bat /offline   may khong tai duoc thu vien: dung node_modules va dist-local chep tu may khac
rem  setup.bat /user      khong can quyen Administrator: chi cai va kiem tra, KHONG mo cong, KHONG tu chay
rem ============================================================
setlocal EnableExtensions
title Cai dat ban du phong DKPS Audio
chcp 65001 >nul
cd /d "%~dp0"

set "NOADMIN="
set "OFFLINE="
set "ARGS=%*"
for %%A in (%*) do (
  if /i "%%A"=="/user" set "NOADMIN=1"
  if /i "%%A"=="/offline" set "OFFLINE=1"
)
if defined NOADMIN goto :start
fltmc >nul 2>&1
if not errorlevel 1 goto :start
echo Dang xin quyen Administrator, bam Yes o cua so hien ra...
if defined ARGS goto :elevate_args
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b
:elevate_args
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '%ARGS%' -Verb RunAs"
exit /b

:start
echo.
echo ============================================================
echo   CAI DAT BAN DU PHONG DANG KY PHAT SONG AUDIO
echo   Thu muc: %~dp0
echo ============================================================
echo.

rem ---------- 1. Node.js ----------
echo [1/7] Kiem tra Node.js 22.19 tro len...
set "NODEDIR="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODEDIR=%ProgramFiles%\nodejs"
rem tac vu tu chay dung tai khoan SYSTEM nen Node phai cai cho moi nguoi dung
if not defined NODEDIR if defined NOADMIN for /f "delims=" %%P in ('where node 2^>nul') do if not defined NODEDIR set "NODEDIR=%%~dpP"
if not defined NODEDIR goto :nonode
set "PATH=%NODEDIR%;%PATH%"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)"
if errorlevel 1 goto :nonode
echo       OK

rem ---------- 2. .env ----------
echo [2/7] File cau hinh .env...
node local\check.mjs --init
if errorlevel 3 goto :newenv
if errorlevel 1 goto :fail
goto :envok
:newenv
echo       Notepad dang mo: dien cac dong con trong, bam Luu, roi DONG Notepad de cai tiep.
notepad .env
:envok
if defined NOADMIN goto :env_done
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action protect
if errorlevel 1 goto :fail
:env_done
echo       OK
set "PORT=8005"
for /f %%p in ('node local\check.mjs --port') do set "PORT=%%p"

rem ---------- 3. Dung ban dang chay ----------
echo [3/7] Dung ban dang chay, neu co...
node local\check.mjs --mode
if errorlevel 2 goto :askbackup
goto :stop
:askbackup
set "GO="
echo       MAY DANG O CHE DO DU PHONG. Cap nhat luc nay lam gian doan viec nhap.
set /p "GO=      Go CO roi Enter de tiep tuc: "
if /i not "%GO%"=="CO" goto :fail
:stop
if defined NOADMIN goto :libs
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action stop -Port %PORT%
if errorlevel 1 goto :fail
echo       OK

:libs
if defined OFFLINE goto :offline
rem giu ban dang chay duoc: cap nhat hong thi tra lai. Con *.old tu lan truoc = lan do do dang, ban .old moi la ban tot
set "SAVED=1"
for %%D in (node_modules dist-local) do (
  if exist "%%D.old" (
    if exist "%%D" rmdir /s /q "%%D"
  ) else (
    if exist "%%D" ren "%%D" "%%D.old"
  )
  if exist "%%D" goto :fail_restore
)
rem ---------- 4. Thu vien ----------
echo [4/7] Cai thu vien, can mang, mat vai phut...
call npm ci --no-audit --no-fund
if errorlevel 1 goto :fail_npm
rem ---------- 5. Build ----------
echo [5/7] Build ung dung...
call npm run local:build
if errorlevel 1 goto :fail_build
goto :check

:offline
echo [4/7] [5/7] Bo qua tai thu vien va build, che do /offline
if not exist "node_modules\hono" goto :fail_offline
if not exist "dist-local\server\main.js" goto :fail_offline

:check
rem ---------- 6. Kiem tra ----------
echo [6/7] Kiem tra cau hinh va ket noi...
node local\check.mjs
if errorlevel 1 goto :fail_check
for %%D in (node_modules dist-local) do if exist "%%D.old" rmdir /s /q "%%D.old"
set "SAVED="
if defined NOADMIN goto :done_user

rem ---------- 7. Firewall, tu chay khi bat may ----------
echo [7/7] Mo cong %PORT%, dat tu chay khi bat may, khoi dong...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action install -Port %PORT%
if errorlevel 1 goto :fail_task
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action start -Port %PORT%
if errorlevel 1 goto :fail_task

echo.
echo ============================================================
echo   CAI DAT XONG - app dang chay
echo ============================================================
echo   Tren may nay: http://localhost:%PORT%
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do for /f "tokens=*" %%b in ("%%a") do echo   Tu may khac:  http://%%b:%PORT%
echo.
echo   Doc cho nguoi truc: docs\nguoi-truc-du-phong.md
echo   Log: logs\console.log        Khoi dong lai: khoi-dong-lai.bat
echo ============================================================
echo.
pause
exit /b 0

:done_user
echo [7/7] Bo qua firewall va tu chay, che do /user. Chay thu: run.bat
echo.
echo CAI DAT XONG.
pause
exit /b 0

:nonode
echo.
echo [LOI] Chua co Node.js 22.19 tro len cai cho moi nguoi dung.
echo       Tai ban LTS 64-bit tai https://nodejs.org , cai mac dinh, roi chay lai setup.bat.
goto :fail
:fail_npm
echo [LOI] Cai thu vien that bai. Kiem tra mang, hoac xem local\README.md muc /offline.
goto :fail_restore
:fail_build
echo [LOI] Build that bai, xem thong bao phia tren.
goto :fail_restore
:fail_offline
echo [LOI] Che do /offline can thu muc node_modules va dist-local chep tu may da build.
goto :fail_restore
:fail_check
echo.
echo [LOI] Con dong LOI o tren. Sua file .env (notepad .env) roi chay lai setup.bat.
goto :fail_restore
:fail_task
echo [LOI] Khong dat duoc tu chay hoac app khong khoi dong. Xem logs\console.log
goto :fail
:fail_restore
rem tra lai ban cu (neu co) va chay lai, de cap nhat hong khong lam mat ban du phong
if not defined SAVED goto :resume
for %%D in (node_modules dist-local) do if exist "%%D.old" (
  if exist "%%D" rmdir /s /q "%%D"
  ren "%%D.old" "%%D"
)
:resume
if defined NOADMIN goto :fail
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local\service.ps1" -Action resume
echo       Neu truoc do da cai: ban cu duoc chay lai. Hay mo thu trang web de kiem tra.
:fail
echo.
echo CAI DAT CHUA HOAN TAT. Chup man hinh nay gui nguoi ho tro.
pause
exit /b 1
