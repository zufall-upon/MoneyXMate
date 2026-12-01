param(
  [Parameter(Mandatory=$true)][ValidateSet('protect','unprotect')][string]$Operation,
  [Parameter(Mandatory=$true)][ValidateSet('accounting','invoice')][string]$Scope
)
$ErrorActionPreference = 'Stop'
$inputBytes = $null
$outputBytes = $null
try {
  Add-Type -AssemblyName System.Security
  $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
  $entropy = [Text.Encoding]::UTF8.GetBytes('MoneyXMate MF API key v1:' + $Scope)
  if ($Operation -eq 'protect') {
    $outputBytes = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  } else {
    try {
      $outputBytes = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    } catch {
      # Read existing encrypted connections without changing or copying their values.
      $legacyEntropy = [Text.Encoding]::UTF8.GetBytes('MoneyOwnMate MF API key v1:' + $Scope)
      try { $outputBytes = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $legacyEntropy, [Security.Cryptography.DataProtectionScope]::CurrentUser) }
      finally { [Array]::Clear($legacyEntropy, 0, $legacyEntropy.Length) }
    }
  }
  [Console]::Out.Write([Convert]::ToBase64String($outputBytes))
} catch {
  [Console]::Error.Write('Windowsの保護された保存情報を処理できませんでした')
  exit 1
} finally {
  if ($inputBytes) { [Array]::Clear($inputBytes, 0, $inputBytes.Length) }
  if ($outputBytes) { [Array]::Clear($outputBytes, 0, $outputBytes.Length) }
}
