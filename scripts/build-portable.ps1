[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SourceRoot,
  [Parameter(Mandatory)][string]$RuntimeDir,
  [Parameter(Mandatory)][string]$OutputFile
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $SourceRoot).Path
$runtime = (Resolve-Path -LiteralPath $RuntimeDir).Path
$out = [IO.Path]::GetFullPath($OutputFile)
if (Test-Path -LiteralPath $out) { throw 'Output file already exists.' }
$node = Join-Path $runtime 'node.exe'
& $node --experimental-sqlite --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; new DatabaseSync(':memory:').close(); if(process.platform!=='win32'||process.arch!=='x64')process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Windows x64 Node.js with SQLite is required.' }
$framework = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$base = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$temp = Join-Path $base ('moneyxmate-pack-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  Add-Type -AssemblyName System.Drawing
  $bundle = New-Item -ItemType Directory -Path (Join-Path $temp 'bundle')
  foreach ($folder in @('src','public')) {
    $origin = Join-Path $root $folder
    $items = Get-ChildItem -LiteralPath $origin -Recurse -Force
    foreach ($item in $items) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link in $folder" }
      if ($item.PSIsContainer) { continue }
      $relative = $item.FullName.Substring($root.Length + 1)
      $allowed = $relative -match '^src\\[\w-]+\.mjs$' -or $relative -eq 'src\mf-dpapi.ps1' -or
        $relative -match '^public\\[\w-]+\.(?:js|css|html)$' -or $relative -eq 'public\favicon.png' -or
        $relative -eq 'public\fonts\SOURCES.json' -or $relative -match '^public\\fonts\\[\w.-]+\.(?:ttf|txt)$'
      if (!$allowed) { throw "Unrecognized application file: $relative" }
      $dest = Join-Path $bundle.FullName $relative
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
      [IO.File]::Copy($item.FullName, $dest)
    }
  }
  foreach ($name in @('package.json','LICENSE','THIRD_PARTY_NOTICES.md','README.md')) {
    [IO.File]::Copy((Join-Path $root $name), (Join-Path $bundle.FullName $name))
  }
  $runtimeTarget = New-Item -ItemType Directory -Path (Join-Path $bundle.FullName 'runtime')
  foreach ($name in @('node.exe','LICENSE')) {
    [IO.File]::Copy((Join-Path $runtime $name), (Join-Path $runtimeTarget.FullName $name))
  }
  $zip = Join-Path $temp 'application.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory($bundle.FullName, $zip)
  $image = [Drawing.Image]::FromFile((Join-Path $root 'public\favicon.png'))
  $bitmap = New-Object Drawing.Bitmap($image, 64, 64)
  $png = New-Object IO.MemoryStream
  $ico = Join-Path $temp 'app.ico'
  $writer = New-Object IO.BinaryWriter([IO.File]::Create($ico))
  try {
    $bitmap.Save($png,[Drawing.Imaging.ImageFormat]::Png)
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
    $writer.Write([byte]64); $writer.Write([byte]64); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([int]$png.Length)
    $writer.Write([int]22); $writer.Write($png.ToArray())
  } finally { $writer.Dispose(); $png.Dispose(); $bitmap.Dispose(); $image.Dispose() }

  $built = Join-Path $temp 'MoneyXMate.exe'
  $source = Join-Path $root 'windows\MoneyXMateTray.cs'
  & (Join-Path $framework 'csc.exe') /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$built" "/win32icon:$ico" "/resource:$zip,MoneyXMate.Payload" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Web.Extensions.dll $source
  if ($LASTEXITCODE -ne 0) { throw 'Portable launcher compilation failed.' }
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out)) | Out-Null
  [IO.File]::Copy($built, $out, $false)
  Write-Output $out
} finally {
  $actual = (Resolve-Path -LiteralPath $temp).Path
  if ([IO.Path]::GetDirectoryName($actual).TrimEnd('\') -eq $base.TrimEnd('\') -and
      [IO.Path]::GetFileName($actual) -match '^moneyxmate-pack-[a-f0-9]{32}$' -and
      !((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    Remove-Item -LiteralPath $actual -Recurse -Force
  }
}
