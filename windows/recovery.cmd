@echo off
chcp 65001 >nul
set "ONEPIC_DATA=%LOCALAPPDATA%\One Pic\Data"
"%~dp0node.exe" --no-warnings "%~dp0server\recover.mjs"
pause
