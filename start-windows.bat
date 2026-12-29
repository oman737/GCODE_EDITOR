@echo off
setlocal
title Mill Check
cd /d "%~dp0"
set "URL=http://127.0.0.1:4173"

if not exist "package.json" (
  echo The app files are not next to this file.
  echo If you downloaded a ZIP, right-click it, choose "Extract All", and start this file from the extracted folder.
  goto fail
)

rem Already running: just open it.
curl -s "%URL%" 2>nul | findstr /c:"Mill Check" >nul
if not errorlevel 1 (
  start "" "%URL%"
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org, install it, then start this file again.
  goto fail
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)"
if errorlevel 1 (
  echo Your Node.js is too old. Get the LTS version from https://nodejs.org, install it, then start this file again.
  goto fail
)

rem Install on the first start, and again only when the package list has changed.
fc /b "package-lock.json" "node_modules\.installed-lock" >nul 2>nul
if not errorlevel 1 goto build
echo First start or updated app: installing. This needs the internet and can take a minute...
call npm ci
if errorlevel 1 (
  echo Installing failed. Check the internet connection and the messages above.
  goto fail
)
copy /y "package-lock.json" "node_modules\.installed-lock" >nul

:build
echo Preparing the app...
call npm run build
if errorlevel 1 (
  echo Building the app failed. See the messages above.
  goto fail
)

echo.
echo Mill Check is starting in your browser at %URL%
echo Keep this window open while you use it. Close it to stop.
echo.
call npm run preview -- --open --strictPort
if errorlevel 1 (
  echo The app stopped with an error. If it says the port is in use, close the other program using port 4173.
  goto fail
)
exit /b 0

:fail
echo.
pause
exit /b 1
