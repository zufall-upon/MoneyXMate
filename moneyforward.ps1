param(
  [ValidatePattern('^[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4}$')]
  [string]$OfficeCode,
  [int[]]$Year,
  [switch]$ListOnly,
  [switch]$JournalsOnly,
  [switch]$AccountingApi,
  [switch]$BalancesOnly
)

$ErrorActionPreference = 'Stop'
if (($ListOnly -and $OfficeCode) -or ($Year -and !$OfficeCode)) {
  throw '-Year を使う場合は -OfficeCode を指定してください。-ListOnly は単独で指定します。'
}
if ($BalancesOnly -and ($JournalsOnly -or $AccountingApi)) {
  throw '-BalancesOnly は他の取得モードと同時に指定できません。'
}
if (($JournalsOnly -or $AccountingApi -or $BalancesOnly) -and (!$OfficeCode -or !$Year)) {
  throw '仕訳の再取得には -OfficeCode と -Year が必要です。'
}
$previousLedgerKey = $env:MONEYFORWARD_API_KEY
$ledgerExitCode = 1
Push-Location -LiteralPath $PSScriptRoot
try {
  $env:MONEYFORWARD_API_KEY = Read-Host -MaskInput 'MoneyForward APIキー'
  if ($BalancesOnly) {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward fetch-balances-api $OfficeCode @Year
  } elseif ($AccountingApi) {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward fetch-journals-api $OfficeCode @Year
  } elseif ($JournalsOnly) {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward fetch-journals $OfficeCode @Year
  } elseif ($OfficeCode) {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward fetch $OfficeCode @Year
  } elseif ($ListOnly) {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward offices
  } else {
    node --experimental-sqlite src/mcp-cli.mjs moneyforward fetch-single
  }
  $ledgerExitCode = $LASTEXITCODE
} finally {
  if ($null -eq $previousLedgerKey) {
    Remove-Item Env:MONEYFORWARD_API_KEY -ErrorAction SilentlyContinue
  } else {
    $env:MONEYFORWARD_API_KEY = $previousLedgerKey
  }
  Pop-Location
}
exit $ledgerExitCode
