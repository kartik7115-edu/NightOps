# NightOps local secret store: DPAPI (CurrentUser) encrypted files in %LOCALAPPDATA%\NightOps\secrets — never in the repository.
#   set:  <value on stdin> | secret.ps1 set <name>     (value is never echoed)
#   get:  secret.ps1 get <name>                         (prints the value to stdout for the calling process only)
#   has:  secret.ps1 has <name>                         (exit 0 if present)
param([Parameter(Mandatory)][ValidateSet("set", "get", "has")][string]$Op, [Parameter(Mandatory)][ValidatePattern("^[a-z0-9-]{1,40}$")][string]$Name)
$ErrorActionPreference = "Stop"
$dir = Join-Path $env:LOCALAPPDATA "NightOps\secrets"
$file = Join-Path $dir "$Name.dpapi"
switch ($Op) {
  "set" {
    $value = [Console]::In.ReadToEnd().Trim()
    if (-not $value) { throw "empty secret" }
    New-Item -ItemType Directory -Force $dir | Out-Null
    ConvertTo-SecureString $value -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -Encoding ascii -NoNewline $file
  }
  "get" {
    if (-not (Test-Path $file)) { exit 2 }
    $s = Get-Content $file | ConvertTo-SecureString
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
  }
  "has" { if (Test-Path $file) { exit 0 } else { exit 2 } }
}
