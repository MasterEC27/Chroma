@echo off
powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*chroma-watcher.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
echo Chroma Watcher stopped.
