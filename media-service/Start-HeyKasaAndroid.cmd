@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "mode=start"
if /I "%~1"=="stop" set "mode=stop"
".venv\Scripts\python.exe" -m app.iphone --device android --catalog "..\ios\HeyKasa\Resources\Catalog\Catalog.sqlite" --state "%LOCALAPPDATA%\HeyKasa\Android-Development\PrivatePlayer" --action "%mode%"
if errorlevel 1 pause
popd
