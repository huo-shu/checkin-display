@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

set "APP=%~dp0"
if "%APP:~-1%"=="\" set "APP=%APP:~0,-1%"
set "PORT=7801"
set "URL=http://127.0.0.1:%PORT%/"

echo.
echo   ============================================
echo     签到大屏 · 本地服务
echo   ============================================
echo.

rem ---------- 1. 选择 Node：随包的优先，其次系统安装 ----------
set "NODE="
set "NPM="
if exist "%APP%\runtime\node\node.exe" (
  rem 只在当前窗口生效，不写系统环境变量；块内不能引用刚设置的变量
  set "PATH=%APP%\runtime\node;%PATH%"
  set "NODE=%APP%\runtime\node\node.exe"
  set "NPM=%APP%\runtime\node\npm.cmd"
  echo   [运行时] 使用随包 Node
)

if not defined NODE for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE if exist "%NVM_SYMLINK%\node.exe" set "NODE=%NVM_SYMLINK%\node.exe"
if not defined NODE for /d %%d in ("%USERPROFILE%\.workbuddy\binaries\node\versions\2*") do if exist "%%~fd\node.exe" set "NODE=%%~fd\node.exe"

if not defined NODE (
  echo   [错误] 没有找到 Node.js。
  echo.
  echo   这个是最小包，需要先安装 Node.js 18 以上版本：
  echo     https://nodejs.org
  echo   或者改用「完整包」，里面自带运行环境。
  echo.
  pause
  exit /b 1
)

if not defined NPM for %%i in ("%NODE%") do if exist "%%~dpi\npm.cmd" set "NPM=%%~dpi\npm.cmd"

echo   [运行时] %NODE%
"%NODE%" -v

rem ---------- 2. 依赖缺失时自动安装 ----------
set "NEED_INSTALL="
if not exist "%APP%\node_modules\xlsx\package.json" set "NEED_INSTALL=1"
if not exist "%APP%\node_modules\puppeteer-core\package.json" set "NEED_INSTALL=1"

if defined NEED_INSTALL (
  if not defined NPM (
    echo   [错误] 找不到 npm.cmd，无法安装依赖。请检查 Node.js 安装是否完整。
    pause
    exit /b 1
  )
  echo.
  echo   [依赖] 首次运行，正在安装（只需一次，约 1~3 分钟）…
  call "%NPM%" install --omit=dev --no-audit --no-fund --loglevel=error
  if errorlevel 1 (
    echo.
    echo   [错误] 依赖安装失败。请检查网络后重新运行本文件。
    pause
    exit /b 1
  )
  echo   [依赖] 安装完成
)

if "%CHECKIN_DRYRUN%"=="1" (
  echo.
  echo   [DRY RUN] 环境检查通过，可以正式启动。
  exit /b 0
)

rem ---------- 3. 启动服务（已在运行则直接开页面）----------
set "RUNNING="
for /f "delims=" %%a in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do set "RUNNING=1"

if not defined RUNNING (
  echo   [服务] 正在启动…
  start "checkin-server" /min "%NODE%" "%APP%\server\index.js"
) else (
  echo   [服务] 端口 %PORT% 已有实例在运行，直接打开页面
)

rem ---------- 4. 等服务就绪 ----------
where curl >nul 2>nul
if errorlevel 1 (
  timeout /t 4 /nobreak >nul
) else (
  set "READY="
  for /l %%i in (1,1,20) do (
    if not defined READY (
      curl -s -o nul --max-time 1 "%URL%api/state" && set "READY=1"
      if not defined READY timeout /t 1 /nobreak >nul
    )
  )
)

if "%CHECKIN_NOOPEN%"=="1" (
  echo   [CHECK] 服务已就绪，跳过打开浏览器。
  exit /b 0
)

start "" "%URL%"

echo.
echo   大屏    %URL%
echo   控制台  %URL%?tab=console   （大屏页按 F2 也可切换）
echo.
echo   关闭服务：关掉任务栏里最小化的 "checkin-server" 窗口。
echo.
exit /b 0
