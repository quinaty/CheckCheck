@echo off
rem ============================================================
rem  CheckCheck 本地启动脚本
rem  双击本文件启动；数据存于 %%APPDATA%%\CheckCheck\
rem  与安装包共用同一份数据库
rem ============================================================
cd /d "%~dp0"

rem Electron 在 Windows 上必须禁沙箱与禁 GPU
set ELECTRON_DISABLE_SANDBOX=1

if not exist "node_modules\electron\dist\electron.exe" (
  echo [ERROR] Electron not found. Please run: npm install
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo Building frontend, please wait...
  call npm.cmd run build
  if errorlevel 1 (
    echo [ERROR] Frontend build failed.
    pause
    exit /b 1
  )
)

start "" "%~dp0node_modules\electron\dist\electron.exe" --no-sandbox --disable-gpu .
exit
