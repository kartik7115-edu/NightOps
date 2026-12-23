# Run this YOURSELF. Stores the Gemini key encrypted with Windows DPAPI (CurrentUser scope):
# only your Windows account on this machine can decrypt it. The key is never printed.
$out = Join-Path $PSScriptRoot "gemini-key.dpapi"
$sec = Read-Host -AsSecureString "Paste the Gemini key (hidden)"
$sec | ConvertFrom-SecureString | Set-Content -Encoding ascii -Path $out
# Owner-only ACL: remove inheritance, grant only the current user and SYSTEM.
$acl = Get-Acl $out
$acl.SetAccessRuleProtection($true, $false)
foreach ($id in @([Security.Principal.WindowsIdentity]::GetCurrent().Name, "NT AUTHORITY\SYSTEM")) {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id, "FullControl", "Allow")))
}
Set-Acl $out $acl
"Saved (DPAPI-encrypted) to $out"
