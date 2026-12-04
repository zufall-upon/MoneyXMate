[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Executable).Path
$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$runId = [guid]::NewGuid().ToString('N')
$temp = Join-Path $tempBase ('moneyxmate-verify-' + $runId)
$mockKey = 'Software\MoneyXMate-Test-' + $runId
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$base = 'http://127.0.0.1:' + $port
$originalPort = $env:MONEYXMATE_PORT
$env:MONEYXMATE_PORT = [string]$port
$tray = $null
function Start-Tray($folder) {
  $app = Join-Path $folder 'MoneyXMate.exe'
  $script:tray = Start-Process -FilePath $app -ArgumentList '--tray' -WindowStyle Hidden -PassThru
  $deadline = [DateTime]::UtcNow.AddSeconds(55)
  do {
    if ($script:tray.HasExited) {throw 'Tray exited during startup'}
    try {$health=Invoke-RestMethod "$base/api/health" -TimeoutSec 2} catch {$health=$null}
    if ($health) {
      if ($health.app -ne 'MoneyXMate' -or $health.workspace -ne $folder -or $health.database -ne (Join-Path $folder 'work\ledger.sqlite')) {throw 'Unexpected service identity'}
      return $health
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  $diagnostic=Join-Path $folder 'work\logs\desktop.log'
  if (Test-Path -LiteralPath $diagnostic) {throw ('Startup failed: ' + (Get-Content -LiteralPath $diagnostic -Encoding UTF8 -Tail 1))}
  throw 'Startup timed out'
}
function Stop-Tray($folder) {
  $stop=Start-Process -FilePath (Join-Path $folder 'MoneyXMate.exe') -ArgumentList '--exit' -WindowStyle Hidden -PassThru -Wait
  if ($stop.ExitCode -ne 0 -or !$script:tray.WaitForExit(15000) -or $script:tray.ExitCode -ne 0) {throw 'Tray shutdown failed'}
  $script:tray.Dispose()
  $script:tray=$null
  $probe=[Net.Sockets.TcpClient]::new()
  try {$probe.Connect('127.0.0.1',$port)} catch [Net.Sockets.SocketException] {} finally {$connected=$probe.Connected; $probe.Dispose()}
  if ($connected) {throw 'Server is still running'}
}
try {
  $folder = (New-Item -ItemType Directory -Path (Join-Path $temp 'portable one') -Force).FullName
  $copy = Join-Path $folder 'MoneyXMate.exe'
  [IO.File]::Copy($exe,$copy)
  # Exercise the same registry operations under a disposable key, not the real login settings.
  $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($copy))
  $fixture = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($mockKey)
  try {
    $constructor=$assembly.GetType('MoneyXMateDesktop.LoginStartup').GetConstructor([type[]]@([Microsoft.Win32.RegistryKey],[string]))
    $login=$constructor.Invoke([object[]]@($fixture.PSObject.BaseObject,$copy.PSObject.BaseObject))
    if ($login.Enabled()) {throw 'Auto-start should be off initially'}
    $login.SetEnabled($true)
    $key = $fixture.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
    try {if (!$login.Enabled() -or $key.GetValue('MoneyXMate') -cne ('"' + $copy + '" --tray')) {throw 'Auto-start command is incorrect'}} finally {$key.Dispose()}
    $login.SetEnabled($false)
    if ($login.Enabled()) {throw 'Auto-start was not removed'}
  } finally {$fixture.Dispose(); [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($mockKey)}
  $health = Start-Tray $folder
  if (!$health.setup_required) {throw 'Fresh portable app should offer setup'}
  foreach ($route in @('/setup','/dashboard.js','/favicon.png')) {
    if ((Invoke-WebRequest -UseBasicParsing "$base$route").StatusCode -ne 200) {throw "Missing asset: $route"}
  }
  $duplicate=Start-Process -FilePath $copy -ArgumentList '--tray' -WindowStyle Hidden -PassThru
  if (!$duplicate.WaitForExit(10000) -or $duplicate.ExitCode -ne 0 -or (Invoke-RestMethod "$base/api/health").pid -ne $health.pid) {throw 'A duplicate launch must reuse the server'}
  $context=(Invoke-RestMethod "$base/api/data-management/context").id
  Stop-Tray $folder
  $moved=Join-Path $temp 'portable moved'
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($moved)) -ne $temp -or [IO.Path]::GetDirectoryName($folder) -ne $temp) {throw 'Unexpected relocation path'}
  [IO.Directory]::Move($folder,$moved)
  $folder=$moved
  $health=Start-Tray $folder
  if ((Invoke-RestMethod "$base/api/data-management/context").id -ne $context) {throw 'Lost the selected ledger after a move'}
  Stop-Tray $folder
  Write-Output 'PASS: embedded runtime, first run, assets, duplicate launch, tray shutdown, folder relocation, optional login registration'
} finally {
  if ($tray -and !$tray.HasExited) {
    try {Stop-Tray $folder} catch {if (!$tray.HasExited) {Stop-Process -InputObject $tray}}
  }
  $env:MONEYXMATE_PORT=$originalPort
  if (Test-Path -LiteralPath $temp) {
    $actual=(Resolve-Path -LiteralPath $temp).Path
    if ([IO.Path]::GetDirectoryName($actual) -eq $tempBase -and [IO.Path]::GetFileName($actual) -eq ('moneyxmate-verify-' + $runId) -and !((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      Remove-Item -LiteralPath $actual -Recurse -Force
    }
  }
}
