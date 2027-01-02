@echo off
rem Chay ban du phong (cong lay tu LOCAL_PORT trong .env, mac dinh 8005). Cai dat: setup.bat
rem   run.bat         chay trong cua so nay (may da cai bang setup.bat: Run as administrator, vi .env bi gioi han quyen)
rem   run.bat auto    chay nen (Task Scheduler): ghi log vao logs\console.log, tu chay lai sau 10 giay neu app dung
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "NODE=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node"
if exist "dist-local\server\main.js" goto :built
echo [loi] Chua build - hay chay setup.bat truoc.
exit /b 1

:built
if /i "%~1"=="auto" goto :auto
"%NODE%" "%~dp0dist-local\server\main.js"
echo App da dung.
pause
exit /b

:auto
if not exist "logs" mkdir logs
:loop
rem log qua 10 MB thi doi ten, giu mot ban cu
if exist "logs\console.log" for %%F in ("logs\console.log") do if %%~zF GTR 10485760 move /y "logs\console.log" "logs\console.old.log" >nul
echo [%date% %time%] khoi dong >> "logs\console.log"
"%NODE%" "%~dp0dist-local\server\main.js" >> "logs\console.log" 2>&1
echo [%date% %time%] app dung, chay lai sau 10 giay >> "logs\console.log"
ping -n 11 127.0.0.1 >nul
goto :loop
