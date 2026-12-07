# Stage-2 preflight for the Windows PC (UE5 + Chaos Flesh + ML Deformer).
# Read-only: changes nothing on the machine. Prints JSON and writes preflight.json next to this script.
#   powershell -ExecutionPolicy Bypass -File tools\deform-harness\windows\preflight.ps1
$ErrorActionPreference = 'Continue'
$r = [ordered]@{ checkedAt = (Get-Date).ToString('o') }

$os = Get-CimInstance Win32_OperatingSystem
$r.os = [ordered]@{ caption = $os.Caption; version = $os.Version; build = [int]$os.BuildNumber; displayVersion = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue).DisplayVersion }
$r.cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1 | ForEach-Object { [ordered]@{ name = $_.Name.Trim(); cores = $_.NumberOfCores; threads = $_.NumberOfLogicalProcessors } })
$r.ramGB = [math]::Round(($os.TotalVisibleMemorySize * 1KB) / 1GB, 1)
$r.ramFreeGB = [math]::Round(($os.FreePhysicalMemory * 1KB) / 1GB, 1)
$r.disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [ordered]@{ drive = $_.DeviceID; freeGB = [math]::Round($_.FreeSpace / 1GB, 1); sizeGB = [math]::Round($_.Size / 1GB, 1) } })

$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
  $r.gpu = @(& nvidia-smi --query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu --format=csv,noheader,nounits | ForEach-Object {
    $f = $_.Split(',') | ForEach-Object { $_.Trim() }
    [ordered]@{ name = $f[0]; driver = $f[1]; vramTotalMiB = [int]$f[2]; vramUsedMiB = [int]$f[3]; utilPct = [int]$f[4] } })
  $r.gpuProcesses = @(& nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits 2>$null | Where-Object { $_ } | ForEach-Object { $_.Trim() })
} else { $r.gpu = 'nvidia-smi not found' }

$launcherDat = 'C:\ProgramData\Epic\UnrealEngineLauncher\LauncherInstalled.dat'
$r.epicLauncher = [ordered]@{
  installed = (Test-Path 'C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe') -or (Test-Path 'C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe')
  engines = @()
}
if (Test-Path $launcherDat) {
  $r.epicLauncher.engines = @((Get-Content $launcherDat -Raw | ConvertFrom-Json).InstallationList | Where-Object { $_.AppName -like 'UE_*' } | ForEach-Object { [ordered]@{ app = $_.AppName; version = $_.AppVersion; path = $_.InstallLocation } })
}

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$r.visualStudio = if (Test-Path $vswhere) { @(& $vswhere -all -products * -format json | ConvertFrom-Json | ForEach-Object { [ordered]@{ name = $_.displayName; version = $_.installationVersion; path = $_.installationPath } }) } else { @() }

function Find-Tool($name, $globs) {
  $c = Get-Command $name -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($g in $globs) { $h = Get-ChildItem $g -ErrorAction SilentlyContinue | Select-Object -First 1; if ($h) { return $h.FullName } }
  return $null
}
$r.tools = [ordered]@{
  node    = Find-Tool 'node' @()
  git     = Find-Tool 'git' @()
  blender = Find-Tool 'blender' @('C:\Program Files\Blender Foundation\Blender*\blender.exe')
}
if ($r.tools.node) { $r.tools.nodeVersion = (& node --version) }

$out = Join-Path $PSScriptRoot 'preflight.json'
$json = $r | ConvertTo-Json -Depth 6
Set-Content -Path $out -Value $json -Encoding UTF8
$json
