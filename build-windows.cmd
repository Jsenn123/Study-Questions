@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-windows.ps1" %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  echo.
  echo Build failed with exit code %CODE%.
  pause
)
exit /b %CODE%
