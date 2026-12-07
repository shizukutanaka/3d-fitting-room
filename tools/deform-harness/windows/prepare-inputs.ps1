# Step W3 (no GUI): pose files, animated GLBs and FBX files for UE.
#   powershell -ExecutionPolicy Bypass -File tools\deform-harness\windows\prepare-inputs.ps1 -Blender "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"
param(
  [Parameter(Mandatory = $true)][string]$Blender,
  [string]$Body = 'public/models/mannequin-a.glb',
  [string]$BodyMesh = 'GEO-body_female_realistic'
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
Set-Location $repo
$work = 'evidence/deform-stage2'
New-Item -ItemType Directory -Force $work | Out-Null
$settings = Get-Content 'tools/deform-harness/ue/stage2-settings.json' -Raw | ConvertFrom-Json
$r = $settings.training.random
$h = 'tools/deform-harness/run.mjs'
function Run($exe, $argv) { & $exe @argv; if ($LASTEXITCODE -ne 0) { throw "$exe $($argv -join ' ') failed ($LASTEXITCODE)" } }

Run node @($h, 'export-poses', '--body', $Body, '--out', "$work/poses.json")
Run node @($h, 'export-poses', '--body', $Body, '--validation', ($settings.training.validationSegments -join ','), '--training-random', $r.frames, '--seed', $r.seed, '--min-distance', $r.minDistance, '--out', "$work/training-poses.json")
Run node @($h, 'export-anim', '--body', $Body, '--poses', "$work/poses.json", '--out', "$work/representative.glb")
Run node @($h, 'export-anim', '--body', $Body, '--poses', "$work/training-poses.json", '--out', "$work/training.glb")
$py = 'tools/deform-harness/blender/glb_to_fbx.py'
Run $Blender @('-b', '--factory-startup', '-P', $py, '--', "$work/representative.glb", "$work/representative.fbx", $BodyMesh, '30')
Run $Blender @('-b', '--factory-startup', '-P', $py, '--', "$work/training.glb", "$work/training.fbx", $BodyMesh, '30')
Copy-Item "$work/representative.fbx" "$work/body.fbx" -Force
Get-ChildItem $work | Select-Object Name, Length
