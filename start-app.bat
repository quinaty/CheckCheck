@echo off
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo [ERROR] Electron not found. Please run: npm install
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo Building frontend, please wait...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Frontend build failed.
    pause
    exit /b 1
  )
)

start "" "%~dp0node_modules\electron\dist\electron.exe" --no-sandbox --disable-gpu .
exit
