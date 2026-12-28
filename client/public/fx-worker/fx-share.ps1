# FX Share v2: pasta comum entre PCs para trocar arquivos, pastas e projetos.
# Uso:
#   .\fx-share.ps1 -Action send -FromPc NOTEBOOK -ToPc SRV -Project "X" -Agent "Sabrina" -Message "Segue." -Files .\relatorio.md, .\pasta
#   .\fx-share.ps1 -Action send -ToPc PUBLICO -Files .\dados.xlsx
#   .\fx-share.ps1 -Action list -Pc SRV
#   .\fx-share.ps1 -Action list -Publico
#   .\fx-share.ps1 -Action receive -Pc SRV -Destination C:\Temp\recebido [-Id 20261221-120000-abc123-NOTEBOOK]
#   .\fx-share.ps1 -Action prune -OlderThanDays 30            (so lista o que seria apagado)
#   .\fx-share.ps1 -Action prune -OlderThanDays 30 -Delete    (apaga do arquivo)
# Sem -ShareRoot, usa FX_SHARE_DIR ou \\SERVIDOR\FX-Share (IP Tailscale do SRV).
# Usar o IP evita conflito com a credencial de \\SERVIDOR (File Server/SERVIDOR 1/2):
# o Windows guarda uma unica credencial por nome de servidor.
# Layout: inbox\<PC>\<id>\manifest.json + arquivos; publico\<id>\; arquivo\<AAAA-MM>\<id>\. Nada e executado.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidateSet('send', 'list', 'receive', 'prune')][string]$Action,
  [string]$FromPc = $env:COMPUTERNAME,
  [string]$ToPc,
  [string]$Pc,
  [string]$Project,
  [string]$Agent,
  [string]$Message,
  [string[]]$Files = @(),
  [string]$Id,
  [string]$Destination,
  [switch]$Publico,
  [int]$MinFreeGB = 10,
  [int]$OlderThanDays = 30,
  [switch]$Delete,
  [switch]$IncludeVcs,
  [string]$ShareRoot = $(if ($env:FX_SHARE_DIR) { $env:FX_SHARE_DIR } else { '\\SERVIDOR\FX-Share' })
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path $ShareRoot)) { throw "Pasta compartilhada indisponivel: $ShareRoot (verifique a credencial no Gerenciador de Credenciais)" }
# Em UNC, Resolve-Path .Path devolve o prefixo do provider (Microsoft.PowerShell.Core\FileSystem::);
# ProviderPath entrega o caminho real para as APIs .NET.
$resolvedRoot = Resolve-Path $ShareRoot
$rootPath = if ($resolvedRoot.ProviderPath) { $resolvedRoot.ProviderPath } else { $resolvedRoot.Path }

$inbox = Join-Path $rootPath 'inbox'
$publicDir = Join-Path $rootPath 'publico'
$archive = Join-Path $rootPath 'arquivo'
$tmpRoot = Join-Path $rootPath '_tmp'
$publicName = 'PUBLICO'

$excludeDirs = @('.venv', 'venv', 'node_modules', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.ipynb_checkpoints')
if (-not $IncludeVcs) { $excludeDirs += '.git' }
$secretNames = @('.env', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519')
$secretExt = @('.pem', '.key', '.pfx', '.p12', '.kdbx')

function Assert-Component([string]$Value, [string]$Label) {
  if (-not $Value -or $Value -eq '.' -or $Value -eq '..' -or $Value -notmatch '^[A-Za-z0-9._-]+$') {
    throw "Nome invalido para ${Label}: '$Value'."
  }
  return $Value
}

function Test-SecretFile([string]$Name) {
  $lower = $Name.ToLowerInvariant()
  if ($secretNames -contains $lower) { return $true }
  if ($lower.StartsWith('.env.') -and @('.env.example', '.env.sample', '.env.template') -notcontains $lower) { return $true }
  return ($secretExt -contains [IO.Path]::GetExtension($lower))
}

function Test-ExcludedDir([string]$Name) {
  return ($excludeDirs -contains $Name.ToLowerInvariant())
}

function Get-FreeBytes([string]$Path) {
  # New-PSDrive devolve Free=0 para UNC; a API do Windows responde certo para pasta local e compartilhamento.
  try {
    if (-not ('FxShare.Native' -as [type])) {
      Add-Type -Namespace 'FxShare' -Name 'Native' -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
public static extern bool GetDiskFreeSpaceEx(string lpDirectoryName, out ulong lpFreeBytesAvailable, out ulong lpTotalNumberOfBytes, out ulong lpTotalNumberOfFreeBytes);
'@
    }
    $free = [uint64]0; $total = [uint64]0; $totalFree = [uint64]0
    if ([FxShare.Native]::GetDiskFreeSpaceEx($Path, [ref]$free, [ref]$total, [ref]$totalFree) -and $total -gt 0) { return [int64]$free }
    return $null
  } catch { return $null }
}

$script:blocked = New-Object System.Collections.ArrayList
$script:entries = New-Object System.Collections.ArrayList
$script:seen = @{}

function Add-FileEntry([string]$full, [string]$relative) {
  if (Test-SecretFile (Split-Path $full -Leaf)) { [void]$script:blocked.Add($relative); return }
  $key = $relative.ToLowerInvariant()
  if ($script:seen.ContainsKey($key)) { throw "Caminho duplicado na entrega: $relative" }
  $script:seen[$key] = $true
  $info = Get-Item -LiteralPath $full
  [void]$script:entries.Add([pscustomobject]@{ Source = $full; Relative = $relative; Length = [int64]$info.Length })
}

function Add-Tree([string]$dir, [string]$prefix) {
  foreach ($child in Get-ChildItem -LiteralPath $dir -Force) {
    if ($child.PSIsContainer) {
      if (Test-ExcludedDir $child.Name) { continue }
      Add-Tree $child.FullName ($prefix + '/' + $child.Name)
    } else {
      Add-FileEntry $child.FullName ($prefix + '/' + $child.Name)
    }
  }
}

function Invoke-Send {
  if (-not $ToPc) { throw 'Informe -ToPc com o PC de destino ou PUBLICO.' }
  if (-not $Files -or $Files.Count -eq 0) { throw 'Informe -Files com um ou mais arquivos ou pastas.' }
  $dest = Assert-Component $ToPc 'destino'
  $from = Assert-Component $FromPc 'origem'
  $isPublic = ($dest.ToUpperInvariant() -eq $publicName)
  $targetRoot = if ($isPublic) { $publicDir } else { Join-Path $inbox $dest }

  $script:entries = New-Object System.Collections.ArrayList
  $script:seen = @{}
  $script:blocked.Clear()
  foreach ($input in $Files) {
    if (-not (Test-Path -LiteralPath $input)) { throw "Caminho nao encontrado: $input" }
    $full = (Resolve-Path -LiteralPath $input).Path
    $leaf = Split-Path $full -Leaf
    if (Test-Path -LiteralPath $full -PathType Leaf) {
      Add-FileEntry $full $leaf
    } else {
      Add-Tree $full $leaf
    }
  }
  if ($script:blocked.Count -gt 0) { throw ("Arquivos com segredo bloqueados: " + ($script:blocked -join ', ') + ". Remova-os da pasta antes de enviar.") }
  if ($script:entries.Count -eq 0) { throw 'Nenhum arquivo para enviar.' }

  $total = [int64](($script:entries | Measure-Object -Property Length -Sum).Sum)
  $free = Get-FreeBytes $rootPath
  if ($null -eq $free -or $free -le 0) {
    Write-Warning 'Nao foi possivel consultar o espaco livre do compartilhamento; seguindo sem a checagem.'
  } else {
    $reserve = [int64]$MinFreeGB * 1GB
    if ($free -lt ($total + $reserve)) {
      throw ("Espaco insuficiente no compartilhamento: livre {0:N1} GB, entrega {1:N2} GB, reserva {2} GB." -f ($free / 1GB), ($total / 1GB), $MinFreeGB)
    }
  }

  New-Item -ItemType Directory -Force -Path $targetRoot, $tmpRoot | Out-Null
  $id = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 6)) + '-' + $from
  $stage = Join-Path $tmpRoot $id
  try {
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $manifestFiles = @()
    foreach ($entry in $script:entries) {
      $destPath = Join-Path $stage ($entry.Relative -replace '/', '\')
      New-Item -ItemType Directory -Force -Path (Split-Path $destPath -Parent) | Out-Null
      Copy-Item -LiteralPath $entry.Source -Destination $destPath -Force
      $hash = (Get-FileHash -LiteralPath $destPath -Algorithm SHA256).Hash.ToLowerInvariant()
      $manifestFiles += [ordered]@{ caminho = $entry.Relative; tamanho = $entry.Length; sha256 = $hash }
    }
    $manifest = [ordered]@{
      versao = 2
      id = $id
      de = [ordered]@{ pc = $from; agente = $Agent; projeto = $Project }
      para = [ordered]@{ pc = $(if ($isPublic) { $publicName } else { $dest }) }
      tipo = $(if ($isPublic) { 'publico' } else { 'entrega' })
      mensagem = $Message
      arquivos = $manifestFiles
      criadoEm = (Get-Date).ToString('o')
      status = 'pending'
    }
    $json = $manifest | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText((Join-Path $stage 'manifest.json'), $json, [Text.UTF8Encoding]::new($false))
    $final = Join-Path $targetRoot $id
    Move-Item -LiteralPath $stage -Destination $final
    Write-Host ("Entrega criada: {0}" -f $final)
    Write-Host ("De {0} para {1} | {2} arquivo(s) | {3:N2} MB" -f $from, $manifest.para.pc, $script:entries.Count, ($total / 1MB))
  } catch {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    throw
  }
}

function Read-Manifest([string]$manifestPath) {
  return (Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Show-Delivery([string]$manifestPath, [string]$kind) {
  try { $m = Read-Manifest $manifestPath } catch { return }
  $items = @($m.arquivos)
  $bytes = 0
  foreach ($a in $items) {
    if ($a -and $a.PSObject.Properties['tamanho']) { $bytes += [int64]$a.tamanho }
  }
  [pscustomobject]@{
    id = $m.id
    de = ("{0} {1}" -f $m.de.pc, $m.de.agente).Trim()
    para = $m.para.pc
    projeto = $m.de.projeto
    mensagem = $m.mensagem
    arquivos = $items.Count
    mb = [math]::Round($bytes / 1MB, 2)
    criadoEm = $m.criadoEm
    caixa = $kind
  }
}

function Invoke-List {
  $rows = @()
  if ($Publico -or ($Pc -and $Pc.ToUpperInvariant() -eq $publicName)) {
    if (Test-Path -LiteralPath $publicDir) {
      foreach ($d in Get-ChildItem -LiteralPath $publicDir -Directory) {
        $mp = Join-Path $d.FullName 'manifest.json'
        if (Test-Path -LiteralPath $mp) { $r = Show-Delivery $mp 'publico'; if ($r) { $rows += $r } }
      }
    }
  } else {
    $pcName = Assert-Component $(if ($Pc) { $Pc } else { $FromPc }) 'PC'
    $dir = Join-Path $inbox $pcName
    if (Test-Path -LiteralPath $dir) {
      foreach ($d in Get-ChildItem -LiteralPath $dir -Directory) {
        $mp = Join-Path $d.FullName 'manifest.json'
        if (Test-Path -LiteralPath $mp) { $r = Show-Delivery $mp 'inbox'; if ($r) { $rows += $r } }
      }
      foreach ($f in Get-ChildItem -LiteralPath $dir -Filter '*.json' -File) {
        $r = Show-Delivery $f.FullName 'inbox (antigo)'; if ($r) { $rows += $r }
      }
    }
  }
  if (-not $rows) { Write-Host 'Nenhuma entrega pendente.'; return }
  $rows | Sort-Object criadoEm | Format-Table -AutoSize
}

function Archive-Target([string]$leaf) {
  $month = Get-Date -Format 'yyyy-MM'
  $archMonth = Join-Path $archive $month
  New-Item -ItemType Directory -Force -Path $archMonth | Out-Null
  $target = Join-Path $archMonth $leaf
  if (Test-Path -LiteralPath $target) { $target = $target + '-' + (Get-Date -Format 'HHmmssfff') }
  return $target
}

function Receive-Folder([string]$deliveryDir) {
  $mp = Join-Path $deliveryDir 'manifest.json'
  $m = Read-Manifest $mp
  $plan = @()
  foreach ($a in @($m.arquivos)) {
    $rel = [string]$a.caminho
    if (-not $rel -or $rel -match '(^|[\\/])\.\.([\\/]|$)' -or [IO.Path]::IsPathRooted($rel) -or $rel -match '^[A-Za-z]:') {
      throw "Caminho invalido no manifesto: $rel"
    }
    $relWin = $rel -replace '/', '\'
    $src = Join-Path $deliveryDir $relWin
    if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "Arquivo ausente na entrega: $rel" }
    $hash = ([string]$a.sha256).ToLowerInvariant()
    if ((Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) { throw "Arquivo corrompido na origem: $rel" }
    $plan += [pscustomobject]@{ Rel = $relWin; Src = $src; Hash = $hash }
  }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  foreach ($item in $plan) {
    $target = Join-Path $Destination $item.Rel
    if (Test-Path -LiteralPath $target) {
      $got = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($got -ne $item.Hash) { throw "Arquivo local ja existe com conteudo diferente: $target" }
    } else {
      New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
      Copy-Item -LiteralPath $item.Src -Destination $target -Force
      $got = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($got -ne $item.Hash) { throw "Falha de verificacao ao copiar: $target" }
    }
  }
  $receipt = [ordered]@{
    id = $m.id
    de = $m.de
    pc = $m.para.pc
    recebidoEm = (Get-Date).ToString('o')
    arquivos = $plan.Count
  }
  [IO.File]::WriteAllText((Join-Path $deliveryDir 'recibo.json'), ($receipt | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
  $targetDir = Archive-Target (Split-Path $deliveryDir -Leaf)
  Move-Item -LiteralPath $deliveryDir -Destination $targetDir
  Write-Host ("Recebido: {0} -> {1} ({2} arquivo(s))" -f $m.id, $Destination, $plan.Count)
}

function Receive-Legacy([string]$manifestFile) {
  $m = Read-Manifest $manifestFile
  $dir = Split-Path $manifestFile -Parent
  $names = @()
  foreach ($name in @($m.arquivos)) {
    $leaf = ([string]$name -replace '\\', '/').Split('/')[-1]
    if (-not $leaf -or $leaf -eq '.' -or $leaf -eq '..') { throw "Arquivo invalido no manifesto: $name" }
    $src = Join-Path $dir $leaf
    if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "Arquivo ausente na entrega: $leaf" }
    $names += $leaf
  }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  foreach ($leaf in $names) {
    $target = Join-Path $Destination $leaf
    if (-not (Test-Path -LiteralPath $target)) { Copy-Item -LiteralPath (Join-Path $dir $leaf) -Destination $target -Force }
  }
  # Arquiva no formato de pasta (manifest.json + arquivos + recibo.json), igual ao v2: o painel lista e abre os arquivos.
  $targetDir = Archive-Target ([IO.Path]::GetFileNameWithoutExtension($manifestFile))
  New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
  foreach ($leaf in $names) {
    $src = Join-Path $dir $leaf
    if (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination (Join-Path $targetDir $leaf) }
  }
  Copy-Item -LiteralPath $manifestFile -Destination (Join-Path $targetDir 'manifest.json') -Force
  Remove-Item -LiteralPath $manifestFile -Force
  $receipt = [ordered]@{
    id = $m.id
    de = $m.de
    pc = $m.para.pc
    recebidoEm = (Get-Date).ToString('o')
    arquivos = $names.Count
    origem = 'formato antigo'
    destino = $Destination
  }
  [IO.File]::WriteAllText((Join-Path $targetDir 'recibo.json'), ($receipt | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
  Write-Host ("Recebido (formato antigo): {0} -> {1} ({2} arquivo(s), arquivado com recibo)" -f $m.id, $Destination, $names.Count)
}

function Invoke-Receive {
  if (-not $Destination) { throw 'Informe -Destination com a pasta local onde os arquivos serao gravados.' }
  $pcName = Assert-Component $(if ($Pc) { $Pc } else { $FromPc }) 'PC'
  $dir = Join-Path $inbox $pcName
  if (-not (Test-Path -LiteralPath $dir)) { throw "Caixa nao encontrada: $dir" }
  $folders = @(Get-ChildItem -LiteralPath $dir -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json') })
  $legacy = @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File)
  if ($Id) {
    $folders = @($folders | Where-Object { $_.Name -eq $Id })
    $legacy = @($legacy | Where-Object { $_.BaseName -eq $Id })
  }
  if ($folders.Count -eq 0 -and $legacy.Count -eq 0) {
    if ($Id) { Write-Host "Nada pendente com id $Id em $pcName (talvez ja recebido)." } else { Write-Host "Nenhuma entrega pendente em $pcName." }
    return
  }
  foreach ($folder in $folders) { Receive-Folder $folder.FullName }
  foreach ($file in $legacy) { Receive-Legacy $file.FullName }
}

function Invoke-Prune {
  if ($OlderThanDays -lt 1) { throw 'OlderThanDays deve ser >= 1.' }
  $limit = (Get-Date).AddDays(-$OlderThanDays)
  $candidates = @()
  if (Test-Path -LiteralPath $archive) {
    foreach ($entry in Get-ChildItem -LiteralPath $archive -Force) {
      if ($entry.PSIsContainer) {
        $direct = Join-Path $entry.FullName 'manifest.json'
        $dirs = if (Test-Path -LiteralPath $direct) { @($entry) } else { @(Get-ChildItem -LiteralPath $entry.FullName -Directory) }
        foreach ($d in $dirs) {
          $mp = Join-Path $d.FullName 'manifest.json'
          $ref = if (Test-Path -LiteralPath $mp) { Get-Item -LiteralPath $mp } else { $d }
          $bytes = 0
          try { $bytes = [int64]((Get-ChildItem -LiteralPath $d.FullName -Recurse -File | Measure-Object -Property Length -Sum).Sum) } catch { }
          $candidates += [pscustomobject]@{ When = $ref.LastWriteTime; Kind = 'pasta'; MB = [math]::Round($bytes / 1MB, 2); Path = $d.FullName }
        }
      } elseif ($entry.Extension -eq '.json') {
        $candidates += [pscustomobject]@{ When = $entry.LastWriteTime; Kind = 'manifesto antigo'; MB = [math]::Round($entry.Length / 1MB, 2); Path = $entry.FullName }
      }
    }
  }
  $old = @($candidates | Where-Object { $_.When -lt $limit } | Sort-Object When)
  if ($old.Count -eq 0) { Write-Host "Nada no arquivo com mais de $OlderThanDays dia(s)."; return }
  $old | Select-Object When, Kind, MB, Path | Format-Table -AutoSize
  if (-not $Delete) { Write-Host ("{0} item(ns) seriam apagados. Rode de novo com -Delete para apagar." -f $old.Count); return }
  foreach ($item in $old) { Remove-Item -LiteralPath $item.Path -Recurse -Force }
  Write-Host ("{0} item(ns) apagado(s) do arquivo." -f $old.Count)
}

switch ($Action) {
  'send' { Invoke-Send }
  'list' { Invoke-List }
  'receive' { Invoke-Receive }
  'prune' { Invoke-Prune }
}
