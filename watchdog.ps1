# 监控看门狗（供计划任务 BinanceMonitorGuard 调用）
# 作用：monitor.js 没在运行才启动；已在运行则什么都不做（避免重复拉起）
# 注意：必须直接 Start-Process node.exe（实测 cmd 包装会被任务回收，直接 node 能存活）
$ErrorActionPreference = 'SilentlyContinue'
$dir = $PSScriptRoot
$lockFile = Join-Path $dir 'monitor.lock'
$logFile = Join-Path $dir 'watchdog.log'

function Test-MonitorAlive {
  if (Test-Path $lockFile) {
    try {
      $lock = Get-Content $lockFile -Raw | ConvertFrom-Json
      $p = Get-Process -Id $lock.pid -ErrorAction Stop
      if ($p -and $p.ProcessName -eq 'node') { return $true }
    } catch { }
  }
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'"
    foreach ($proc in $procs) {
      if ($proc.CommandLine -and $proc.CommandLine -match 'monitor\.js') { return $true }
    }
  } catch { }
  return $false
}

Add-Content $logFile ("[{0}] watchdog check start" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))

if (Test-MonitorAlive) {
  Add-Content $logFile ("[{0}] monitor already running, skip" -f (Get-Date -Format 'HH:mm:ss'))
  exit 0
}

Remove-Item $lockFile -ErrorAction SilentlyContinue

# 直接隐藏启动 node.exe（无窗口、跨任务存活已验证）
$outLog = Join-Path $dir 'monitor.log'
$errLog = Join-Path $dir 'monitor_err.log'
$node = (Get-Command node.exe).Source
$p = Start-Process -FilePath $node -ArgumentList 'monitor.js' -WorkingDirectory $dir -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
Add-Content $logFile ("[{0}] watchdog launched monitor pid={1}" -f (Get-Date -Format 'HH:mm:ss'), $p.Id)
