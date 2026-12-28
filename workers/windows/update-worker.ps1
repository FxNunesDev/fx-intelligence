param([switch]$WaitForWorkerExit)
# Atualiza somente os scripts do FX Worker do usuário atual; preserva worker.json e pareamento.
# Também cria o watchdog que reinicia o Worker se ele parar, e o atalho enable-startup.ps1.
$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA 'FX Control Center\Worker'
$taskName = 'FX Control Center Worker'
$watchdogName = 'FX Control Center Watchdog'
$lock = Join-Path $dest 'updating.lock'

function Install-Watchdog {
  # Reinicia o Worker se ele parar; não interfere numa atualização por causa do updating.lock.
  $watchdog = Join-Path $dest 'fx-watchdog.ps1'
  $body = @'
# FX Watchdog: reinicia o Worker se ele parar de rodar. Gerado automaticamente.
$ErrorActionPreference = 'SilentlyContinue'
$lock = Join-Path $env:LOCALAPPDATA 'FX Control Center\Worker\updating.lock'
if (Test-Path -LiteralPath $lock) { exit }
$task = Get-ScheduledTask -TaskName 'FX Control Center Worker'
if ($task -and $task.State -ne 'Running' -and $task.State -ne 'Disabled') { Start-ScheduledTask -TaskName 'FX Control Center Worker' }
'@
  [IO.File]::WriteAllText($watchdog, $body, (New-Object Text.UTF8Encoding($true)))
  try {
    $existing = Get-ScheduledTask -TaskName $watchdogName -ErrorAction SilentlyContinue
    if ($existing) { Unregister-ScheduledTask -TaskName $watchdogName -Confirm:$false | Out-Null }
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument ("-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$watchdog`"")
    $once = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2)) -RepetitionInterval (New-TimeSpan -Minutes 2)
    $logon = New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName $watchdogName -Action $action -Trigger @($once, $logon) -Settings $settings | Out-Null
  } catch { }
}

function Install-StartupHelper {
  # Script para rodar UMA vez como Administrador: sobe o Worker no boot, sem depender de logon.
  $helper = Join-Path $dest 'enable-startup.ps1'
  $body = @'
# Execute como ADMINISTRADOR uma vez neste PC.
# Registra o Worker para subir no boot (mesmo sem logon) e no logon.
$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:LOCALAPPDATA 'FX Control Center\Worker'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument ("-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$dest\fx-worker.ps1`"")
$triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $user))
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'FX Control Center Worker' -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName 'FX Control Center Worker'
Start-Sleep -Seconds 10
$state = (Get-ScheduledTask -TaskName 'FX Control Center Worker').State
if ($state -eq 'Running') { Write-Host 'Worker registrado no logon, na sessao do usuario (com desktop).' -ForegroundColor Green }
else { Write-Host ("Worker registrado, estado atual: " + $state) -ForegroundColor Yellow }
'@
  [IO.File]::WriteAllText($helper, $body, (New-Object Text.UTF8Encoding($true)))
}

foreach ($name in @('fx-worker.ps1', 'gateway-request.js', 'update-worker.ps1')) {
  if (-not (Test-Path -LiteralPath (Join-Path $source $name) -PathType Leaf)) { throw "Arquivo de atualização ausente: $name" }
}
# fx-share.ps1 é opcional nesta etapa: Workers antigos (allowed de 3 arquivos) ainda não o enviam no pacote.
$hasShareHelper = Test-Path -LiteralPath (Join-Path $source 'fx-share.ps1') -PathType Leaf
if (-not (Test-Path -LiteralPath (Join-Path $dest 'worker.json') -PathType Leaf)) { throw 'Worker não está instalado para este usuário; nada foi alterado.' }
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
$backup = Join-Path $env:TEMP ("FX-Worker-Backup-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backup | Out-Null
foreach ($name in @('fx-worker.ps1', 'gateway-request.js', 'update-worker.ps1', 'fx-share.ps1')) {
  $current = Join-Path $dest $name
  if (Test-Path -LiteralPath $current -PathType Leaf) { Copy-Item -LiteralPath $current -Destination (Join-Path $backup $name) }
}
# Trava o watchdog durante a troca de arquivos.
New-Item -ItemType File -Path $lock -Force | Out-Null
try {
  if ($task.State -eq 'Running' -and $WaitForWorkerExit) {
    $deadline = (Get-Date).AddSeconds(30)
    do {
      Start-Sleep -Milliseconds 250
      $task = Get-ScheduledTask -TaskName $taskName
    } while ($task.State -eq 'Running' -and (Get-Date) -lt $deadline)
    if ($task.State -eq 'Running') { throw 'O Worker não encerrou por conta própria; os arquivos não foram alterados.' }
  } elseif ($task.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $taskName
    $deadline = (Get-Date).AddSeconds(20)
    do {
      Start-Sleep -Milliseconds 250
      $task = Get-ScheduledTask -TaskName $taskName
    } while ($task.State -eq 'Running' -and (Get-Date) -lt $deadline)
    if ($task.State -eq 'Running') { throw 'O Worker não parou dentro de 20 segundos; arquivos preservados.' }
  }
  Copy-Item -LiteralPath (Join-Path $source 'fx-worker.ps1') -Destination (Join-Path $dest 'fx-worker.ps1') -Force
  Copy-Item -LiteralPath (Join-Path $source 'gateway-request.js') -Destination (Join-Path $dest 'gateway-request.js') -Force
  # Helper do FX Share: fica junto do Worker e também na cópia local usada pelos agentes.
  if ($hasShareHelper) {
    Copy-Item -LiteralPath (Join-Path $source 'fx-share.ps1') -Destination (Join-Path $dest 'fx-share.ps1') -Force
    $shareHelperDir = Join-Path $env:LOCALAPPDATA 'FXShare'
    New-Item -ItemType Directory -Force -Path $shareHelperDir | Out-Null
    Copy-Item -LiteralPath (Join-Path $source 'fx-share.ps1') -Destination (Join-Path $shareHelperDir 'fx-share.ps1') -Force
  }
  Install-Watchdog
  Install-StartupHelper
  Start-ScheduledTask -TaskName $taskName
  Write-Host 'FX Worker atualizado e iniciado. Watchdog instalado; pareamento preservado.' -ForegroundColor Green
} catch {
  foreach ($name in @('fx-worker.ps1', 'gateway-request.js', 'update-worker.ps1', 'fx-share.ps1')) {
    $old = Join-Path $backup $name
    if (Test-Path -LiteralPath $old -PathType Leaf) { Copy-Item -LiteralPath $old -Destination (Join-Path $dest $name) -Force }
  }
  try { Start-ScheduledTask -TaskName $taskName } catch { }
  throw
} finally {
  Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
  if ($WaitForWorkerExit) { Remove-Item -LiteralPath $source -Recurse -Force -ErrorAction SilentlyContinue }
}
