[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$CheckOnly,
  [ValidateRange(1024, 65535)][int]$Port = 4317
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
$databaseFile = Join-Path $projectRoot 'work\ledger.sqlite'
$appUrl = 'http://127.0.0.1:' + $Port
$startupMutex = $null
$lockOwned = $false

function Get-AppHealth {
  try { return Invoke-RestMethod -Uri ($appUrl + '/api/health') -TimeoutSec 2 } catch { return $null }
}

function Test-OurApp($Health) {
  return $null -ne $Health -and (@('MoneyXMate','MoneyOwnMate') -contains [string]$Health.app) -and
    [String]::Equals([string]$Health.workspace, $projectRoot, [StringComparison]::OrdinalIgnoreCase) -and
    [String]::Equals([string]$Health.database, $databaseFile, [StringComparison]::OrdinalIgnoreCase)
}

function Test-Listening {
  $client = [Net.Sockets.TcpClient]::new()
  try {
    $pending = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $pending.AsyncWaitHandle.WaitOne(400)) { return $false }
    $client.EndConnect($pending)
    return $true
  } catch { return $false } finally { $client.Close() }
}

try {
  if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'src\server.mjs') -PathType Leaf)) {
    throw 'アプリ本体が見つかりません。起動ファイルはMoneyXMateのフォルダ内に置いてください。'
  }

  $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $candidates = @((Join-Path $projectRoot 'runtime\node.exe'))
  if ($nodeCommand) { $candidates += $nodeCommand.Source }
  $nodeExecutable = $null
  foreach ($candidate in $candidates | Select-Object -Unique) {
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    $versionOutput = & $candidate --version 2>$null
    $candidateVersion = @($versionOutput)[0]
    if ($LASTEXITCODE -eq 0 -and $candidateVersion -match '^v(\d+)\.(\d+)\.(\d+)') {
      if ([version]$candidateVersion.Substring(1) -ge [version]'22.14.0') {
        $nodeExecutable = $candidate
        $nodeVersion = $candidateVersion
        break
      }
    }
  }
  if (-not $nodeExecutable) { throw 'Node.js 22.14以降が見つかりません。Node.jsを用意してからもう一度起動してください。' }
  if ($CheckOnly) {
    [pscustomobject]@{ workspace=$projectRoot; database=$databaseFile; node=$nodeExecutable; version=$nodeVersion; url=$appUrl } | ConvertTo-Json -Compress
    exit 0
  }

  $sha = [Security.Cryptography.SHA256]::Create()
  try { $lockKey = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot.ToLowerInvariant() + ':' + $Port))).Replace('-', '') } finally { $sha.Dispose() }
  $startupMutex = [Threading.Mutex]::new($false, ('Local\MoneyXMate-' + $lockKey))
  try { $lockOwned = $startupMutex.WaitOne(20000) } catch [Threading.AbandonedMutexException] { $lockOwned = $true }
  if (-not $lockOwned) { throw '別の起動処理が進行中です。少し待ってから開いてください。' }

  $health = Get-AppHealth
  if (Test-OurApp $health) {
    Write-Host 'MoneyXMateは起動済みです。'
  } else {
    if (Test-Listening) { throw 'このポートは別のアプリ、別フォルダの帳簿、または旧版が使用中です。既存のプロセスには触れず停止しました。' }
    $logFolder = Join-Path $projectRoot 'work\logs'
    New-Item -ItemType Directory -Path $logFolder -Force | Out-Null
    $runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $outputLog = Join-Path $logFolder ('server-' + $runId + '.out.log')
    $errorLog = Join-Path $logFolder ('server-' + $runId + '.err.log')
    $previousPort = $env:PORT
    $previousDatabase = $env:LEDGER_DB
    try {
      $env:PORT = [string]$Port
      $env:LEDGER_DB = $databaseFile
      $appProcess = Start-Process -FilePath $nodeExecutable -ArgumentList @('--experimental-sqlite', 'src/server.mjs') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput $outputLog -RedirectStandardError $errorLog -PassThru
    } finally {
      $env:PORT = $previousPort
      $env:LEDGER_DB = $previousDatabase
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
      $health = Get-AppHealth
      if (Test-OurApp $health) { break }
      $appProcess.Refresh()
      if ($appProcess.HasExited) { throw ('起動できませんでした。記録を確認してください: ' + $errorLog) }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not (Test-OurApp $health)) {
      # Only this launch's process is stopped; a pre-existing app is never killed.
      $appProcess.Refresh()
      if (-not $appProcess.HasExited) { Stop-Process -Id $appProcess.Id }
      throw ('起動の確認ができませんでした。記録: ' + $errorLog)
    }
    Write-Host 'MoneyXMateを起動しました。'
  }
  Write-Host $appUrl
  if (-not $NoBrowser) { $openUrl = if ($health.setup_required) { $appUrl + '/setup' } else { $appUrl }; Start-Process -FilePath $openUrl | Out-Null }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
} finally {
  if ($lockOwned) { $startupMutex.ReleaseMutex() }
  if ($startupMutex) { $startupMutex.Dispose() }
}
