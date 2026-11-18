@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ---------- locate node ----------
rem 双击运行时继承的是 Explorer 的环境变量，不一定有 node；这里按优先级找一遍。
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

if not exist "%~dp0tools\record-menu.mjs" (
  echo.
  echo   [ERROR] tools\record-menu.mjs not found.
  echo   Put this file back into the check-in system folder.
  echo.
  pause
  exit /b 1
)

echo.
echo   Node: "%NODE%"
"%NODE%" "%~dp0tools\record-menu.mjs"
set RC=%ERRORLEVEL%
echo.
if not "%RC%"=="0" echo   [EXIT %RC%]
pause
