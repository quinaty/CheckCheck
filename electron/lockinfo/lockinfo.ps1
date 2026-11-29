param([string]$Path)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Add-Type -Path (Join-Path $root 'RestartManager.cs')

$rows = [RmLock]::Who($Path)
if (-not $rows -or $rows.Count -eq 0) {
  Write-Output 'NONE'
  exit 0
}

foreach ($row in $rows) {
  $parts = $row.Split('|')
  $pidValue = [int]$parts[0]
  $appName = $parts[1]
  $cmd = ''
  try {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue" -ErrorAction Stop
    if ($p) { $cmd = $p.CommandLine }
  } catch {}
  Write-Output ("{0}|{1}|{2}" -f $pidValue, $appName, $cmd)
}
