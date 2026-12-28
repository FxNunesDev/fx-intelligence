# Instala o FX Worker no usuário atual. Não instala OpenCode nem copia credenciais.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$worker = Join-Path $root 'fx-worker.ps1'
$gatewayClient = Join-Path $root 'gateway-request.js'
$workerUpdater = Join-Path $root 'update-worker.ps1'
$dest = Join-Path $env:LOCALAPPDATA 'FX Control Center\Worker'
if (-not (Test-Path -LiteralPath $worker) -or -not (Test-Path -LiteralPath $gatewayClient) -or -not (Test-Path -LiteralPath $workerUpdater)) { throw 'Arquivos do FX Worker não estão completos junto do instalador.' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js não foi localizado. O OpenCode precisa estar instalado neste usuário.' }
$opencode = (Get-Command opencode.exe -ErrorAction SilentlyContinue).Source
if (-not $opencode) { $candidate = Join-Path $env:APPDATA 'npm\node_modules\@opencode\cli\bin\opencode.exe'; if (Test-Path -LiteralPath $candidate) { $opencode = $candidate } }
if (-not $opencode) { throw 'OpenCode não foi localizado. Instale e autentique o OpenCode neste computador e execute novamente.' }
$gateway = (Read-Host 'Endereço HTTPS do gateway FX mostrado no painel').Trim().TrimEnd('/')
if ($gateway -notmatch '^https://[^/]+:4752$') { throw 'Endereço inválido. Use o HTTPS privado da porta 4752 mostrado no painel.' }
$code = (Read-Host 'Cole o código temporário de pareamento (expira em dez minutos)').Trim()
if ($code -notmatch '^[A-Fa-f0-9-]{16,80}$') { throw 'Código de pareamento inválido. Cole o código completo, sem espaços.' }
$tailscale = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if (-not $tailscale) { throw 'Tailscale não encontrado; este Worker precisa estar na mesma tailnet.' }
$status = (& $tailscale status --json | ConvertFrom-Json)
$nodeId = [string]$status.Self.PublicKey
if ($nodeId -notmatch '^nodekey:[0-9a-f]{64}$') { throw 'Tailscale não informou a chave pública do computador para pareamento.' }
$gatewayHost = ([Uri]$gateway).DnsSafeHost.TrimEnd('.').ToLowerInvariant()
$tailnetPeers = @($status.Peer.PSObject.Properties | ForEach-Object { $_.Value })
$gatewayPeer = $tailnetPeers | Where-Object { ([string]$_.DNSName).TrimEnd('.').ToLowerInvariant() -eq $gatewayHost -and $_.Online -eq $true } | Select-Object -First 1
$gatewayAddress = @($gatewayPeer.TailscaleIPs | Where-Object { $_ -match '^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:\d{1,3})\.(?:\d{1,3})$' } | Select-Object -First 1)[0]
if (-not $gatewayAddress) { throw 'O Tailscale não listou o computador central online. Confira a conexão Tailscale deste PC.' }
$pairBody = @{ code = $code; nodeId = $nodeId; name = $env:COMPUTERNAME; os = 'Windows'; version = '1.1.14'; opencode = '2.x' } | ConvertTo-Json -Compress
try {
  $payload = @{ host = $gatewayHost; address = $gatewayAddress; path = '/v1/pair'; body = ($pairBody | ConvertFrom-Json) } | ConvertTo-Json -Depth 10 -Compress
  $proc = [Diagnostics.Process]::new()
  $proc.StartInfo = [Diagnostics.ProcessStartInfo]::new($node, "`"$gatewayClient`"")
  $proc.StartInfo.UseShellExecute = $false; $proc.StartInfo.CreateNoWindow = $true
  $proc.StartInfo.RedirectStandardInput = $true; $proc.StartInfo.RedirectStandardOutput = $true; $proc.StartInfo.RedirectStandardError = $true
  [void]$proc.Start()
  $pairBytes = [Text.Encoding]::UTF8.GetBytes($payload)
  $proc.StandardInput.BaseStream.Write($pairBytes, 0, $pairBytes.Length)
  $proc.StandardInput.BaseStream.Flush()
  $proc.StandardInput.Close()
  $pairText = $proc.StandardOutput.ReadToEnd(); $pairError = $proc.StandardError.ReadToEnd(); $proc.WaitForExit()
  if ($proc.ExitCode -ne 0) { throw "Falha HTTPS do pareamento ($pairError)." }
  $pair = $pairText | ConvertFrom-Json
} catch { throw "Não foi possível parear pelo Tailscale: $($_.Exception.Message)" }
if (-not $pair.workerId -or -not $pair.token) { throw 'O painel não concluiu o pareamento.' }
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Copy-Item -LiteralPath $worker -Destination (Join-Path $dest 'fx-worker.ps1') -Force
Copy-Item -LiteralPath $gatewayClient -Destination (Join-Path $dest 'gateway-request.js') -Force
Copy-Item -LiteralPath $workerUpdater -Destination (Join-Path $dest 'update-worker.ps1') -Force
$protected = (ConvertTo-SecureString -String $pair.token -AsPlainText -Force | ConvertFrom-SecureString)
$config = @{ gateway = $gateway; gatewayAddress = $gatewayAddress; workerId = $pair.workerId; protectedToken = $protected }
$config | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $dest 'worker.json') -Encoding UTF8
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$(Join-Path $dest 'fx-worker.ps1')`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'FX Control Center Worker' -Action $action -Trigger $trigger -Settings $settings -Description 'Worker privado do FX Control Center; usa OpenCode local.' -Force | Out-Null
Start-ScheduledTask -TaskName 'FX Control Center Worker'
$code = $null; $pair.token = $null; $pairBody = $null
Write-Host 'FX Worker pareado e iniciado. O token foi protegido pelo Windows para este usuário.' -ForegroundColor Green

# Watchdog: reinicia o Worker se ele parar (a cada 5 minutos e no logon).
$watchdog = Join-Path $dest 'fx-watchdog.ps1'
$watchdogLines = @(
  '# FX Watchdog: reinicia o Worker se ele parar de rodar. Gerado automaticamente.',
  '$ErrorActionPreference = ''SilentlyContinue''',
  '$lock = Join-Path $env:LOCALAPPDATA ''FX Control Center\Worker\updating.lock''',
  'if (Test-Path -LiteralPath $lock) { exit }',
  '$task = Get-ScheduledTask -TaskName ''FX Control Center Worker''',
  'if ($task -and $task.State -ne ''Running'' -and $task.State -ne ''Disabled'') { Start-ScheduledTask -TaskName ''FX Control Center Worker'' }'
)
[IO.File]::WriteAllLines($watchdog, $watchdogLines, (New-Object Text.UTF8Encoding($true)))
try {
  $wAction = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$watchdog`""
  $wTriggers = @(
    (New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2)) -RepetitionInterval (New-TimeSpan -Minutes 2)),
    (New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name))
  )
  $wSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
  Register-ScheduledTask -TaskName 'FX Control Center Watchdog' -Action $wAction -Trigger $wTriggers -Settings $wSettings -Force | Out-Null
  Write-Host 'Watchdog do Worker registrado (revisa a cada 5 minutos).' -ForegroundColor Green
} catch { Write-Host 'Watchdog não pôde ser registrado agora; a próxima atualização tenta de novo.' -ForegroundColor Yellow }