@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-moneyownmate.ps1" %*
set "moneyown_exit=%errorlevel%"
if not "%moneyown_exit%"=="0" pause
exit /b %moneyown_exit%
