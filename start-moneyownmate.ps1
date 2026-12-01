# Compatibility entry point for existing shortcuts.
& (Join-Path $PSScriptRoot 'start-moneyxmate.ps1') @args
exit $LASTEXITCODE
