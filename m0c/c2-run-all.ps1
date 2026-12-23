# Runs every C2 case from a clean state, in order. Usage: powershell -File c2-run-all.ps1 <tag>
param([string]$tag = "run")
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$seq = [ordered]@{
  "req-nojournal" = @("run"); "req-optout" = @("run"); "req-baddir" = @("run"); "req-ok" = @("run"); "lost-midrun" = @("run");
  "notapplied"    = @("crash", "implicit", "explicit-earliest", "guarded", "inspect", "resolve", "guarded", "replay-first");
  "applied"       = @("crash", "implicit", "explicit-earliest", "guarded", "inspect", "resolve", "guarded", "replay-first");
  "hazard-latest" = @("crash", "implicit", "latest-unguarded");
  "newrun"        = @("crash", "implicit", "newrun");
}
New-Item -ItemType Directory -Force "evidence" | Out-Null
foreach ($case in $seq.Keys) {
  node c2-journal.mjs $case reset | Out-Null
  foreach ($phase in $seq[$case]) {
    $null = node c2-journal.mjs $case $phase 2>$null
    "{0,-14} {1,-18} exit={2}" -f $case, $phase, $LASTEXITCODE
  }
  Copy-Item "state\c2-$case\results.jsonl" "evidence\c2-$case-$tag.jsonl" -ErrorAction SilentlyContinue
}
