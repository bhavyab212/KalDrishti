@echo off
cd /d "%~dp0"
tasklist /FI "IMAGENAME eq KalDrishti.exe" /NH | findstr /I /C:"KalDrishti.exe" >nul
if not errorlevel 1 (
  echo An installed KalDrishti instance is already running.
  echo Right-click its system tray icon and choose Quit, then launch this file again.
  pause
  exit /b 1
)
if exist "model-library\manifest.json" set "KALDRISHTI_MODEL_LIBRARY=%~dp0model-library\manifest.json"
node "scripts\desktop-build-current.mjs"
if errorlevel 1 (
  call npm run build
  if errorlevel 1 exit /b 1
)
call npm start -- %*
