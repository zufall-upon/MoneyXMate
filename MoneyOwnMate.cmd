@echo off
rem Compatibility entry point for existing shortcuts.
call "%~dp0MoneyXMate.cmd" %*
exit /b %errorlevel%
