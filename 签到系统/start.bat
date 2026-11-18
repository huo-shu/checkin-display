@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ---------- locate node ----------
set "NODE=%NODE_EXE%"
if not defined NODE for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE if exist "%NVM_SYMLINK%\node.exe" set "NODE=%NVM_SYMLINK%\node.exe"
if not defined NODE for /d %%d in ("%USERPROFILE%\.workbuddy\binaries\node\versions\2*") do if exist "%%~fd\node.exe" set "NODE=%%~fd\node.exe"

if not defined NODE (
  echo.
  echo   [ERROR] Node.js 18+ not found.
  echo   Install it from https://nodejs.org, then run this file again.
  echo   Or set NODE_EXE to the full path of node.exe.
  echo.
  pause
  exit /b 1
)

echo.
echo   Node: "%NODE%"
if "%CHECKIN_DRYRUN%"=="1" (
  echo   [DRY RUN] 环境正常，可以正式启动。
  exit /b 0
)
start "checkin-server" /min "%NODE%" "%~dp0server\index.js"
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:7801/display"

echo.
echo   Display : http://127.0.0.1:7801/display
echo   Admin   : http://127.0.0.1:7801/admin
echo.
echo   Press any key to open the admin console.
pause >nul
start "" "http://127.0.0.1:7801/admin"
