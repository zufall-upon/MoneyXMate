@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-moneyxmate.ps1" %*
set "moneyxmate_exit=%errorlevel%"
if not "%moneyxmate_exit%"=="0" pause
exit /b %moneyxmate_exit%
