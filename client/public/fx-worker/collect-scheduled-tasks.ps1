param(
  [switch]$StatusOnly,
  [int]$Limit = 300
)
# Coletor somente leitura do Agendador de Tarefas do Windows (usado pelo NOTEBOOK).
# Nunca modifica nem executa tarefas. Nunca devolve Arguments: apenas extrai caminhos de script seguros.
# Contrato: ok=false em falha geral/acesso negado; ok=true com complete=$false, failedTasks e/ou truncated
# quando a coleta é parcial. Remoção de tarefa só pode ser confirmada quando complete=$true.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Limit-Text([object]$value, [int]$max) {
  if ($null -eq $value) { return '' }
  $s = [string]$value
  $s = ($s -replace '[\x00-\x1F\x7F]', ' ').Trim()
  if ($s.Length -gt $max) { $s = $s.Substring(0, $max) }
  return $s
}

function Get-ScriptPathFromArguments([string]$arguments) {
  if (-not $arguments) { return '' }
  $pattern = '\.(py|bat|cmd|ps1|vbs|js|exe)$'
  foreach ($m in [regex]::Matches($arguments, '"([^"]{1,500})"')) {
    $candidate = $m.Groups[1].Value.Trim()
    if ($candidate -match $pattern -and $candidate -notmatch '^-' -and $candidate -notmatch '^[A-Za-z0-9_]+=') { return $candidate }
  }
  foreach ($m in [regex]::Matches($arguments, '(?i)(?:^|\s)([^\s"]+\.(?:py|bat|cmd|ps1|vbs|js|exe))(?=\s|$)')) {
    $candidate = $m.Groups[1].Value.Trim()
    if ($candidate -match $pattern -and $candidate -notmatch '^-' -and $candidate -notmatch '^[A-Za-z0-9_]+=') { return $candidate }
  }
  return ''
}

function Convert-ToEpochMs([object]$value) {
  if ($null -eq $value) { return $null }
  try {
    $d = [datetime]$value
    if ($d.Year -lt 2000 -or $d.Year -gt 2099) { return $null }
    return [long]([DateTimeOffset]::new($d).ToUnixTimeMilliseconds())
  } catch { return $null }
}

function Get-TriggerKind([object]$trigger) {
  $typeName = ''
  try { if ($trigger.CimClass -and $trigger.CimClass.CimClassName) { $typeName = [string]$trigger.CimClass.CimClassName } } catch { }
  if (-not $typeName) { try { $typeName = $trigger.GetType().Name } catch { } }
  if ($typeName -match 'Daily') { return 'daily' }
  if ($typeName -match 'Weekly') { return 'weekly' }
  if ($typeName -match 'Monthly') { return 'monthly' }
  if ($typeName -match 'Logon') { return 'logon' }
  if ($typeName -match 'Boot') { return 'boot' }
  if ($typeName -match 'Idle') { return 'idle' }
  if ($typeName -match 'Event') { return 'event' }
  if ($typeName -match 'SessionState') { return 'session-state' }
  if ($typeName -match 'Registration') { return 'registration' }
  if ($typeName -match 'Time') { return 'time' }
  return 'unknown'
}

function Convert-Triggers([object]$task) {
  $out = @()
  try {
    foreach ($t in @($task.Triggers)) {
      if ($null -eq $t) { continue }
      $item = @{ kind = (Get-TriggerKind $t) }
      try { $item.enabled = [bool]$t.Enabled } catch { }
      try { if ($t.StartBoundary) { $item.startBoundary = (Limit-Text ([string]$t.StartBoundary) 80) } } catch { }
      try { if ($t.EndBoundary) { $item.endBoundary = (Limit-Text ([string]$t.EndBoundary) 80) } } catch { }
      try { if ($t.Repetition) {
        if ($t.Repetition.Interval) { $item.interval = (Limit-Text ([string]$t.Repetition.Interval) 40) }
        if ($t.Repetition.Duration) { $item.duration = (Limit-Text ([string]$t.Repetition.Duration) 40) }
      } } catch { }
      try { if ($null -ne $t.DaysInterval) { $item.daysInterval = [int]$t.DaysInterval } } catch { }
      try { if ($null -ne $t.WeeksInterval) { $item.weeksInterval = [int]$t.WeeksInterval } } catch { }
      try { if ($null -ne $t.DaysOfWeek -and $t.DaysOfWeek -isnot [array]) { $item.daysOfWeek = [int]$t.DaysOfWeek } } catch { }
      try { if ($null -ne $t.MonthsOfYear -and $t.MonthsOfYear -isnot [array]) { $item.monthsOfYear = [int]$t.MonthsOfYear } } catch { }
      try {
        $days = @()
        foreach ($d in @($t.DaysOfMonth)) { if ($null -ne $d) { $days += [int]$d } }
        if ($days.Count -gt 0) { $item.daysOfMonth = @($days) }
      } catch { }
      try { if ($t.RandomDelay) { $item.randomDelay = (Limit-Text ([string]$t.RandomDelay) 40) } } catch { }
      try { if ($t.Delay) { $item.delay = (Limit-Text ([string]$t.Delay) 40) } } catch { }
      $out += $item
    }
  } catch { }
  return @($out)
}

function Convert-Actions([object]$task) {
  $out = @()
  try {
    foreach ($a in @($task.Actions)) {
      if ($null -eq $a) { continue }
      $exec = ''
      $wd = ''
      $argsText = ''
      try { if ($a.PSObject.Properties['Execute']) { $exec = [string]$a.Execute } } catch { }
      try { if ($a.PSObject.Properties['WorkingDirectory']) { $wd = [string]$a.WorkingDirectory } } catch { }
      try { if ($a.PSObject.Properties['Arguments']) { $argsText = [string]$a.Arguments } } catch { }
      if (-not $exec -and -not $wd -and -not $argsText) { continue }
      $scriptPath = Get-ScriptPathFromArguments $argsText
      $out += @{
        execute = (Limit-Text $exec 500)
        workingDirectory = (Limit-Text $wd 500)
        scriptPath = (Limit-Text $scriptPath 500)
      }
    }
  } catch { }
  return @($out)
}

function Convert-Task([object]$task, [bool]$OnlyStatus) {
  $info = $null
  try { $info = Get-ScheduledTaskInfo -TaskName $task.TaskName -TaskPath $task.TaskPath -ErrorAction Stop } catch { throw }
  $state = 'Unknown'
  try { if ($null -ne $task.State) { $state = [string]$task.State } } catch { }
  $enabled = ($state -ne 'Disabled')
  try { if ($task.Settings -and $null -ne $task.Settings.Enabled) { $enabled = [bool]$task.Settings.Enabled } } catch { }
  $lastRun = $null
  $nextRun = $null
  $lastResult = $null
  $missed = $null
  if ($null -ne $info) {
    try { $lastRun = Convert-ToEpochMs $info.LastRunTime } catch { }
    try { $nextRun = Convert-ToEpochMs $info.NextRunTime } catch { }
    try {
      if ($null -ne $info.LastTaskResult) {
        $r = [long]$info.LastTaskResult
        if ($r -lt 0) { $r = $r + 4294967296 }
        if ($r -ge 0 -and $r -le 4294967295) { $lastResult = $r }
      }
    } catch { }
    try { if ($null -ne $info.NumberOfMissedRuns) { $missed = [int]$info.NumberOfMissedRuns } } catch { }
  }
  $base = @{
    taskName = (Limit-Text ([string]$task.TaskName) 260)
    taskPath = (Limit-Text ([string]$task.TaskPath) 500)
    state = $state
    enabled = [bool]$enabled
    lastRunAt = $lastRun
    nextRunAt = $nextRun
    lastResultCode = $lastResult
    missedRuns = $missed
  }
  if ($OnlyStatus) { return $base }
  $base.description = (Limit-Text ([string]$task.Description) 1000)
  $base.author = (Limit-Text ([string]$task.Author) 200)
  $base.actions = @(Convert-Actions $task)
  $base.triggers = @(Convert-Triggers $task)
  return $base
}

try {
  $all = @(Get-ScheduledTask -ErrorAction Stop)
  $filtered = @()
  foreach ($task in $all) {
    $path = [string]$task.TaskPath
    $author = [string]$task.Author
    if ($path -like '\Microsoft\*') { continue }
    if ($author -match '^(?i)(Microsoft|Microsoft Corporation)') { continue }
    $filtered += $task
  }
  $filtered = @($filtered | Sort-Object TaskPath, TaskName)
  $truncated = $false
  if ($filtered.Count -gt $Limit) {
    $filtered = @($filtered | Select-Object -First $Limit)
    $truncated = $true
  }
  $items = @()
  $failedTasks = @()
  $accessDenied = $false
  foreach ($task in $filtered) {
    try {
      $items += (Convert-Task $task ([bool]$StatusOnly))
    } catch {
      $message = Limit-Text $_.Exception.Message 240
      if ($message -match '(?i)(access|denied|negad|unauthorized|0x80070005|privil)') { $accessDenied = $true }
      $failedTasks += @{
        taskName = (Limit-Text ([string]$task.TaskName) 260)
        taskPath = (Limit-Text ([string]$task.TaskPath) 500)
        error = $message
      }
    }
  }
  $failedCount = $failedTasks.Count
  $complete = ((-not $StatusOnly) -and (-not $truncated) -and ($failedCount -eq 0))
  $result = @{
    ok = $true
    collectedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    computerName = [string]$env:COMPUTERNAME
    mode = $(if ($StatusOnly) { 'status' } else { 'full' })
    complete = $complete
    truncated = $truncated
    failedCount = $failedCount
    failedTasks = @($failedTasks)
    accessDenied = $accessDenied
    tasks = @($items)
  }
  $result | ConvertTo-Json -Depth 8 -Compress
} catch {
  $message = Limit-Text $_.Exception.Message 300
  $denied = ($message -match '(?i)(access|denied|negad|unauthorized|0x80070005|privil)')
  @{ ok = $false; error = $message; accessDenied = $denied } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
