<#
.SYNOPSIS
Gives MSI its place in the pool: first in line, and its share of NewsDemon.

.DESCRIPTION
Run on MSI by deploy/pool/keep-releases-current.sh just before it stages a
release there, so the worker reads the settings when the release hand-off
restarts it. Idempotent: a setting already present is left alone.

- SEYIRLIK_WORKER_CAPABILITIES and SEYIRLIK_WORKER_RANK=10: MSI downloads
  and encodes, ahead of the Mac (20) and the server (30).
- SABnzbd's NewsDemon servers to 30 connections. The plan allows 50 at once
  and the server's SABnzbd uses 20.
#>
$ErrorActionPreference = 'Stop'
$settings = 'C:\Seyirlik\config\settings.env'
if (-not (Test-Path -LiteralPath $settings)) { throw "$settings not found" }

$bytes = [IO.File]::ReadAllBytes($settings)
$bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
$lines = [Collections.Generic.List[string]]::new()
foreach ($l in [IO.File]::ReadAllLines($settings)) { $lines.Add($l) }
$wanted = [ordered]@{
  SEYIRLIK_WORKER_CAPABILITIES = 'downloads,encode,trickplay,transcribe'
  SEYIRLIK_WORKER_RANK = '10'
}
$changed = $false
foreach ($key in $wanted.Keys) {
  if (-not ($lines | Where-Object { $_ -like "$key=*" })) {
    $lines.Add("$key=$($wanted[$key])")
    $changed = $true
  }
}
if ($changed) {
  Copy-Item $settings "$settings.bak-pool" -Force
  [IO.File]::WriteAllLines($settings, $lines, [Text.UTF8Encoding]::new($bom))
  'settings: pool keys added'
} else {
  'settings: already in the pool'
}

$ini = Join-Path $env:LOCALAPPDATA 'sabnzbd\sabnzbd.ini'
if (-not (Test-Path -LiteralPath $ini)) { 'sabnzbd: no ini here; connections unchanged'; exit 0 }
$key = ((Get-Content $ini | Where-Object { $_ -match '^api_key\s*=' } | Select-Object -First 1) -split '=', 2)[1].Trim()
$port = ((Get-Content $ini | Where-Object { $_ -match '^port\s*=' } | Select-Object -First 1) -split '=', 2)[1].Trim()
$base = "http://127.0.0.1:$port/api"
try {
  $servers = (Invoke-RestMethod -Uri $base -Method Get -TimeoutSec 20 -Body @{
      mode = 'get_config'; section = 'servers'; apikey = $key; output = 'json' }).config.servers
} catch {
  'sabnzbd: not answering; connections unchanged'
  exit 0
}
foreach ($server in $servers | Where-Object { $_.host -like '*newsdemon*' }) {
  if ([int]$server.connections -ne 30) {
    Invoke-RestMethod -Uri $base -Method Get -TimeoutSec 20 -Body @{
      mode = 'set_config'; section = 'servers'; keyword = $server.name
      connections = '30'; apikey = $key; output = 'json' } | Out-Null
  }
  "sabnzbd: $($server.name) at 30 connections"
}
