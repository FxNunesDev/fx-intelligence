$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName 'FX Control Center Worker' -Confirm:$false -ErrorAction SilentlyContinue
$folder = Join-Path $env:LOCALAPPDATA 'FX Control Center\Worker'
if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
Write-Host 'FX Worker removido deste usuário.'
