# Installs the built setup file silently, checks that both programs start, and removes everything again.
# Meant for a throwaway machine such as a CI runner.
$ErrorActionPreference = 'Stop'
$dist = Join-Path $PSScriptRoot '..\dist'
$target = Join-Path $env:TEMP 'FreqcastInstall'

function Test-Start($file, $label) {
  $data = Join-Path $env:TEMP "freqcast-data-$label"
  $env:FREQCAST_DATA = $data
  $process = Start-Process $file -PassThru
  $library = Join-Path $data 'freqcast.json'
  $end = (Get-Date).AddSeconds(90)
  while (-not (Test-Path $library) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 300 }
  if (-not (Test-Path $library)) { throw "$label did not start" }
  Start-Sleep 3
  $windows = Get-Process 'Radio*XP*' | Where-Object { $_.MainWindowTitle -eq 'Radio XP' }
  if (-not $windows) { throw "$label shows no window" }
  Write-Host "$label starts and shows its window"
  Get-Process 'Radio*XP*' | Stop-Process -Force
  Start-Sleep 2
}

$setup = Get-ChildItem $dist -Filter 'Radio-XP-Setup-*.exe' | Select-Object -First 1
# NSIS wants /D last and without quotes.
Start-Process $setup.FullName -ArgumentList '/S', "/D=$target" -Wait
Test-Start (Join-Path $target 'Radio XP.exe') 'installed'
Test-Start (Get-ChildItem $dist -Filter 'Radio-XP-Portable-*.exe' | Select-Object -First 1).FullName 'portable'
Start-Process (Join-Path $target 'Uninstall Radio XP.exe') -ArgumentList '/S' -Wait
$end = (Get-Date).AddSeconds(30)
while ((Test-Path (Join-Path $target 'Radio XP.exe')) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 500 }
if (Test-Path (Join-Path $target 'Radio XP.exe')) { throw 'uninstall left the program behind' }
Write-Host 'uninstalled'
