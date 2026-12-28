# Executar uma vez como administrador no computador central. Regra apenas para a interface Tailscale e a porta do Worker.
$ErrorActionPreference = 'Stop'
$status = (& tailscale status --json | ConvertFrom-Json)
$ips = @($status.Self.TailscaleIPs | Where-Object { $_ -match '^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.' })
if (-not $ips.Count) { throw 'Tailscale não conectado; nenhuma regra foi criada.' }
$adapter = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -in $ips } | Select-Object -First 1
if (-not $adapter) { throw 'Não foi possível identificar a interface Tailscale; nenhuma regra foi criada.' }
$alias = (Get-NetAdapter -InterfaceIndex $adapter.InterfaceIndex).Name
$name = 'FX Worker Gateway (Tailscale only)'
$existing = @(Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue)
if ($existing.Count) {
  throw "A regra '$name' já existe. Confira o escopo manualmente; nenhuma regra foi substituída."
}
New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4752 -RemoteAddress '100.64.0.0/10' -InterfaceAlias $alias -Profile Any | Out-Null
Write-Host "Regra limitada à interface $alias, porta TCP 4752 e endereços privados Tailscale." -ForegroundColor Green
