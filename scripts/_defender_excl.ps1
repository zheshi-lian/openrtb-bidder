# scripts/_defender_excl.ps1 - add/remove ONE temporary Windows Defender path exclusion (for an A/B fsync experiment).
# Usage: powershell -File scripts/_defender_excl.ps1 -Mode add|remove|list -Path <dir>
# ASCII only (Windows PowerShell 5.1 mis-reads BOM-less UTF-8 files).
param([string]$Mode = 'list', [string]$Path = '')
$ErrorActionPreference = 'Continue'
if ($Mode -eq 'add') {
  if (-not (Test-Path -LiteralPath $Path)) { 'path does not exist, abort'; exit 2 }
  $before = @(Get-MpPreference).ExclusionPath
  if ($before -contains $Path) { 'already excluded: ' + $Path; exit 0 }
  Add-MpPreference -ExclusionPath $Path
  $after = @(Get-MpPreference).ExclusionPath
  ('excluded now: {0}' -f ($after -contains $Path))
} elseif ($Mode -eq 'remove') {
  $before = @(Get-MpPreference).ExclusionPath
  if (-not ($before -contains $Path)) { 'not in exclusion list: ' + $Path; exit 0 }
  Remove-MpPreference -ExclusionPath $Path
  $after = @(Get-MpPreference).ExclusionPath
  ('still excluded: {0}' -f ($after -contains $Path))
}
'--- current exclusions ---'
(Get-MpPreference).ExclusionPath | ForEach-Object { '  ' + $_ }
