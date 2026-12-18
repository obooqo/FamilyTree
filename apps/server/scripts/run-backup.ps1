# 每日定时备份入口（由 Windows 计划任务 FamilyTree-DailyBackup 调用，也可手动运行）
$ErrorActionPreference = 'Continue'
$serverDir = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent $serverDir)
$backupDir = if ($env:BACKUP_DIR) { $env:BACKUP_DIR } else { Join-Path $repoRoot 'backups' }
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$log = Join-Path $backupDir 'backup.log'
Set-Location $serverDir
$ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $log -Value "===== $ts 开始备份 =====" -Encoding UTF8
& "D:\Works\FamilyTree\demos\core-demo\node_modules\.bin\tsx.cmd" scripts\backup.ts 2>&1 | ForEach-Object { Add-Content -Path $log -Value $_ -Encoding UTF8 }
Add-Content -Path $log -Value "===== 退出码 $LASTEXITCODE =====" -Encoding UTF8
exit $LASTEXITCODE