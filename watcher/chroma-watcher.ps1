# =============================================================================
# Chroma — Lightweight Windows Watcher (PowerShell + .NET)
# Polls every 3.5s for heavy games/apps & Win32 fullscreen gaming state,
# and serves http://127.0.0.1:49173/status (with CORS) for Spotify Chroma.
# Near-0% CPU footprint, zero external dependencies.
# =============================================================================

$ErrorActionPreference = "SilentlyContinue"

# Single-instance guard via named Mutex
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\ChromaWatcherMutex", [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$configPath = Join-Path $scriptDir "watcher-config.json"

# Win32 P/Invoke for official Windows Fullscreen / D3D Gaming state + foreground process
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ChromaWin32 {
    [DllImport("shell32.dll")]
    public static extern int SHQueryUserNotificationState(out int pquns);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@

function Load-WatcherConfig {
    $default = [ordered]@{
        port             = 49173
        pollIntervalMs   = 3500
        detectFullscreen = $true
        processes        = @(
            "valorant.exe", "cs2.exe", "fortniteclient-win64-shipping.exe",
            "cyberpunk2077.exe", "eldenring.exe", "gta5.exe",
            "blender.exe", "adobe premiere pro.exe", "resolve.exe", "obs64.exe"
        )
    }

    if (Test-Path $configPath) {
        try {
            $parsed = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($parsed.port) { $default.port = [int]$parsed.port }
            if ($parsed.pollIntervalMs) { $default.pollIntervalMs = [int]$parsed.pollIntervalMs }
            if ($null -ne $parsed.detectFullscreen) { $default.detectFullscreen = [bool]$parsed.detectFullscreen }
            if ($parsed.processes) {
                $default.processes = @($parsed.processes | ForEach-Object { ([string]$_).Trim().ToLower() } | Where-Object { $_ -ne "" })
            }
        } catch {}
    }
    return $default
}

$script:config = Load-WatcherConfig
$script:status = [ordered]@{
    optimize = $false
    reason   = "idle"
    app      = $null
}

function Update-WatcherStatus {
    $optimize = $false
    $reason = "idle"
    $app = $null

    # 1. Check configured heavy games / apps
    $watchSet = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($p in $script:config.processes) {
        $name = $p.ToLower()
        if ($name.EndsWith(".exe")) { $name = $name.Substring(0, $name.Length - 4) }
        [void]$watchSet.Add($name)
    }

    if ($watchSet.Count -gt 0) {
        $procs = [System.Diagnostics.Process]::GetProcesses()
        foreach ($proc in $procs) {
            $pn = $proc.ProcessName.ToLower()
            if ($watchSet.Contains($pn)) {
                $optimize = $true
                $reason = "process"
                $app = "$pn.exe"
                break
            }
        }
    }

    # 2. Check Windows Fullscreen / D3D Gaming state (if enabled and not already triggered)
    if (-not $optimize -and $script:config.detectFullscreen) {
        $quns = 0
        $hr = [ChromaWin32]::SHQueryUserNotificationState([ref]$quns)
        # 2 = QUNS_BUSY (fullscreen app), 3 = QUNS_RUNNING_D3D_FULL_SCREEN (DX game)
        if ($hr -eq 0 -and ($quns -eq 2 -or $quns -eq 3)) {
            $fgName = $null
            $hwnd = [ChromaWin32]::GetForegroundWindow()
            if ($hwnd -ne [IntPtr]::Zero) {
                [uint32]$fgPid = 0
                [void][ChromaWin32]::GetWindowThreadProcessId($hwnd, [ref]$fgPid)
                if ($fgPid -gt 0) {
                    try {
                        $fgProc = [System.Diagnostics.Process]::GetProcessById([int]$fgPid)
                        $fgName = $fgProc.ProcessName.ToLower()
                    } catch {}
                }
            }
            # Ignore Spotify itself or Windows shell
            if ($fgName -and $fgName -notin @("spotify", "explorer", "shellexperiencehost", "searchhost")) {
                $optimize = $true
                $reason = "fullscreen"
                $app = "$fgName.exe"
            }
        }
    }

    $script:status = [ordered]@{
        optimize = $optimize
        reason   = $reason
        app      = $app
    }
}

# Start local HTTP listener on 127.0.0.1:<port>
$port = $script:config.port
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$port/")
try {
    $listener.Start()
} catch {
    $mutex.ReleaseMutex()
    exit 1
}

Update-WatcherStatus
$lastCheck = [DateTime]::UtcNow
$pendingTask = $listener.GetContextAsync()

try {
    while ($listener.IsListening) {
        # Periodic status refresh every pollIntervalMs
        if (([DateTime]::UtcNow - $lastCheck).TotalMilliseconds -ge $script:config.pollIntervalMs) {
            Update-WatcherStatus
            $lastCheck = [DateTime]::UtcNow
        }

        if ($pendingTask.Wait(250)) {
            $ctx = $pendingTask.Result
            $pendingTask = $listener.GetContextAsync()

            $req = $ctx.Request
            $res = $ctx.Response

            $res.Headers.Add("Access-Control-Allow-Origin", "*")
            $res.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            $res.Headers.Add("Access-Control-Allow-Headers", "Content-Type")
            $res.ContentType = "application/json; charset=utf-8"

            if ($req.HttpMethod -eq "OPTIONS") {
                $res.StatusCode = 204
                $res.Close()
                continue
            }

            if ($req.Url.AbsolutePath -eq "/status" -and $req.HttpMethod -eq "GET") {
                $json = $script:status | ConvertTo-Json -Compress
                $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
                $res.StatusCode = 200
                $res.OutputStream.Write($bytes, 0, $bytes.Length)
                $res.Close()
                continue
            }

            if ($req.Url.AbsolutePath -eq "/config" -and $req.HttpMethod -eq "POST") {
                try {
                    $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
                    $body = $reader.ReadToEnd()
                    $reader.Close()
                    $incoming = $body | ConvertFrom-Json

                    if ($null -ne $incoming.detectFullscreen) {
                        $script:config.detectFullscreen = [bool]$incoming.detectFullscreen
                    }
                    if ($null -ne $incoming.processes) {
                        $script:config.processes = @($incoming.processes | ForEach-Object { ([string]$_).Trim().ToLower() } | Where-Object { $_ -ne "" })
                    }

                    $script:config | ConvertTo-Json -Depth 4 | Set-Content -Path $configPath -Encoding UTF8
                    Update-WatcherStatus

                    $okBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
                    $res.StatusCode = 200
                    $res.OutputStream.Write($okBytes, 0, $okBytes.Length)
                } catch {
                    $res.StatusCode = 400
                }
                $res.Close()
                continue
            }

            $res.StatusCode = 404
            $res.Close()
        }
    }
} finally {
    if ($listener.IsListening) { $listener.Stop() }
    $listener.Close()
    $mutex.ReleaseMutex()
}
