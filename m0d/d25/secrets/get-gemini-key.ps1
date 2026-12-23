# Tirion header helper (Local settings only). Decrypts the DPAPI file and writes the key
# to stdout for Tirion's x-goog-api-key header. Fails closed (exit 1, no output) if missing.
$ErrorActionPreference = "Stop"
try {
  $f = Join-Path $PSScriptRoot "gemini-key.dpapi"
  $sec = (Get-Content -Raw -Path $f).Trim() | ConvertTo-SecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
} catch { exit 1 }
