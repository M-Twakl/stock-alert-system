# demo.ps1 - short commands for the demo, on Windows PowerShell.
#
#   .\demo.ps1 status          what branch, what is running, prices/sec and lag
#   .\demo.ps1 up | down       bring the stack up or down (data is kept)
#   .\demo.ps1 reset           full wipe: deletes the recorded benchmark runs too
#   .\demo.ps1 redis stop|start|status
#   .\demo.ps1 alert AAPL 190 above
#   .\demo.ps1 replay 10
#   .\demo.ps1 load | load-clean
#   .\demo.ps1 naive | fixed   switch branch, keeping the recorded benchmark runs
#   .\demo.ps1 verify          every alert that fired produced exactly one notification
#   .\demo.ps1 outbox          the outbox rows, to show a delivery still waiting
#
# If PowerShell refuses to run the file, allow local scripts for this window:
#   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
#
# Every command prints what it is about to do and what it found, in plain sentences.

[CmdletBinding()]
param(
    [Parameter(Position = 0)][string]$Command = 'status',
    [Parameter(Position = 1)][string]$Arg1,
    [Parameter(Position = 2)][string]$Arg2,
    [Parameter(Position = 3)][string]$Arg3
)

$ErrorActionPreference = 'Continue'
$Api = 'http://localhost:8000'
$DefaultSymbol = 'AAPL'
$NaiveBranch = 'phase-2-broken'
$FixedBranch = 'phase-3-fixed'

if ($PSScriptRoot) { Set-Location -Path $PSScriptRoot }

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Detail([string]$Text) { Write-Host "    $Text" }
function Stop-With([string]$Text) { Write-Host "!! $Text" -ForegroundColor Red; exit 1 }

function Test-Docker {
    try {
        $null = & docker info --format '{{.ServerVersion}}' 2>&1
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Assert-Docker {
    if (-not (Test-Docker)) {
        Stop-With 'Docker is not running. Start Docker Desktop, wait until it says it is running, then try again.'
    }
}

function Get-RunningServices {
    try {
        $out = & docker compose ps --services --filter 'status=running' 2>$null
    } catch {
        return @()
    }
    if ($LASTEXITCODE -ne 0) { return @() }
    return @($out | Where-Object { $_ -and $_.Trim() -ne '' })
}

function Assert-Stack {
    $running = Get-RunningServices
    if ($running.Count -eq 0) {
        Stop-With 'The stack is not running. Start it with: .\demo.ps1 up'
    }
    return $running
}

function Get-Branch {
    try {
        $branch = & git rev-parse --abbrev-ref HEAD 2>$null
    } catch {
        return 'unknown'
    }
    if ($LASTEXITCODE -ne 0) { return 'unknown' }
    return ([string]($branch | Select-Object -First 1)).Trim()
}

function Get-BranchLabel([string]$Branch) {
    if ($Branch -eq $NaiveBranch) { return 'the naive baseline' }
    if ($Branch -eq $FixedBranch) { return 'the fixed version' }
    if ($Branch -eq 'phase-4-measure') { return 'the measuring branch' }
    if ($Branch -eq 'phase-5-kafka') { return 'the Kafka version' }
    if ($Branch -eq 'main') { return 'phase 1' }
    return 'an unknown branch'
}

function Get-DashboardState {
    try {
        return Invoke-RestMethod -Uri "$Api/api/dashboard" -Headers @{ Accept = 'application/json' } -TimeoutSec 10
    } catch {
        return $null
    }
}

function Wait-ForApi([int]$Seconds = 90) {
    Write-Detail "Waiting for the dashboard to answer at $Api ..."
    $waited = 0
    while ($waited -lt $Seconds) {
        if (Get-DashboardState) { return $true }
        Start-Sleep -Seconds 3
        $waited = $waited + 3
    }
    return $false
}

function Invoke-Compose([string[]]$ComposeArgs) {
    & docker compose @ComposeArgs
    if ($LASTEXITCODE -ne 0) {
        Stop-With ("docker compose " + ($ComposeArgs -join ' ') + ' failed. The output above says why.')
    }
}

function Invoke-Up {
    Assert-Docker
    Write-Step ("Starting the stack from branch " + (Get-Branch) + ".")
    Write-Detail 'Nothing is wiped: Postgres keeps its rows and the recorded benchmark runs.'
    Invoke-Compose @('up', '-d', '--build')
    if (Wait-ForApi) {
        Write-Step "Up. Dashboard: $Api"
    } else {
        Write-Detail "The containers started but the dashboard is not answering yet. Wait a few seconds, then run: .\demo.ps1 status"
    }
}

function Invoke-Down {
    Assert-Docker
    Write-Step ("Taking the stack down from branch " + (Get-Branch) + ".")
    Write-Detail 'No -v: the alerts stay and the recorded benchmark runs stay.'
    Invoke-Compose @('down')
}

function Invoke-Reset {
    Assert-Docker
    Write-Step 'Full reset. This deletes the database volume, so the alerts AND the recorded benchmark runs go with it.'
    Write-Detail 'Use it before the first act, or after the demo is over. Never in the middle of the demo.'
    Invoke-Compose @('down', '-v')
    Invoke-Compose @('up', '-d', '--build')
    if (Wait-ForApi) {
        Write-Step "Reset done, everything starts from zero. Dashboard: $Api"
    } else {
        Write-Detail 'The containers started but the dashboard is not answering yet. Run: .\demo.ps1 status'
    }
}

function Invoke-Redis([string]$Action) {
    Assert-Docker
    if (-not $Action) { $Action = 'status' }
    switch ($Action.ToLower()) {
        'stop' {
            $null = Assert-Stack
            Write-Step 'Stopping Redis. The API keeps answering, which is the point of Act 2.'
            Invoke-Compose @('stop', 'redis')
            Write-Detail 'Redis is stopped. Create an alert next: .\demo.ps1 alert AAPL 190 above'
        }
        'start' {
            Write-Step 'Starting Redis again.'
            Invoke-Compose @('start', 'redis')
            Write-Detail 'Give it a second, then watch the outbox deliver: docker compose logs -f outbox'
        }
        'status' {
            $running = Get-RunningServices
            if ($running -contains 'redis') {
                Write-Step 'Redis is running.'
            } else {
                Write-Step 'Redis is not running.'
            }
        }
        default {
            Stop-With "Unknown redis action '$Action'. Use: .\demo.ps1 redis stop | start | status"
        }
    }
}

function Invoke-Alert([string]$A1, [string]$A2, [string]$A3) {
    Assert-Docker
    $null = Assert-Stack
    $symbol = $DefaultSymbol
    $target = $A1
    $direction = $A2
    if ($A3) {
        $symbol = $A1
        $target = $A2
        $direction = $A3
    }
    if (-not $target) { Stop-With 'Give a target price, for example: .\demo.ps1 alert AAPL 190 above' }
    if (-not $direction) { Stop-With 'Say which way the price has to move: above or below.' }
    if (-not $A3) {
        Write-Detail "No symbol given, so using $DefaultSymbol."
    }
    $direction = $direction.ToLower()
    if (($direction -ne 'above') -and ($direction -ne 'below')) {
        Stop-With "Direction must be above or below, not '$direction'."
    }
    $symbol = $symbol.ToUpper()
    Write-Step "Creating an alert: tell me when $symbol goes $direction $target."
    Invoke-Compose @('exec', '-T', 'engine', 'node', 'scripts/create-alert.js', '--symbol', $symbol, '--target', $target, '--direction', $direction)
}

function Invoke-Replay([string]$Times) {
    Assert-Docker
    $null = Assert-Stack
    if (-not $Times) { $Times = '10' }
    if ($Times -notmatch '^[0-9]+$') { Stop-With 'replay takes a count, for example: .\demo.ps1 replay 10' }
    Write-Step "Replaying the trigger $Times times on the newest $DefaultSymbol alert."
    Write-Detail 'It finds that alert itself, so there is no id to copy.'
    Invoke-Compose @('exec', '-T', 'engine', 'node', 'scripts/replay-trigger.js', '--symbol', $DefaultSymbol, '--latest', '--times', $Times)
}

function Invoke-Load([switch]$Clean) {
    Assert-Docker
    $null = Assert-Stack
    if ($Clean) {
        Write-Step 'Removing the load-test alerts (symbol LOADTEST) and leaving everything else alone.'
        Invoke-Compose @('exec', '-T', 'engine', 'node', 'scripts/load-test-t2.js', '--cleanup')
        return
    }
    Write-Step 'Running the T2 load test: 100,000 alerts on one symbol, then prices at that symbol.'
    Write-Detail 'It takes a couple of minutes, and it records its numbers on the benchmark page.'
    Invoke-Compose @('exec', '-T', 'engine', 'node', 'scripts/load-test-t2.js')
}

function Invoke-Outbox {
    Assert-Docker
    $null = Assert-Stack
    Write-Step 'The outbox rows: which alert, how many delivery attempts, and when the cache got it.'
    Write-Detail 'An empty processed_at means it is still waiting for Redis.'
    Invoke-Compose @('exec', '-T', 'postgres', 'psql', '-U', 'stock', '-d', 'stock_alerts', '-c', 'select alert_id, attempts, processed_at from outbox order by id desc limit 10')
}

function Invoke-Switch([string]$Branch, [string]$Label) {
    Assert-Docker
    $current = Get-Branch
    if ($current -eq $Branch) {
        Write-Step "Already on $Branch ($Label). Restarting the stack so it runs this branch's code."
    } else {
        Write-Step "Switching from $current to $Branch ($Label)."
    }
    Write-Detail 'Plain down, no -v: Postgres keeps the recorded benchmark runs, so the page can show both columns.'
    Invoke-Compose @('down')
    if ($current -ne $Branch) {
        Write-Step "Checking out $Branch."
        & git checkout $Branch
        if ($LASTEXITCODE -ne 0) { Stop-With "git checkout $Branch failed. Commit or stash your changes first." }
    }
    Invoke-Compose @('up', '-d', '--build')
    if (Wait-ForApi) {
        $nowBranch = Get-Branch
        Write-Step ("Now on " + $nowBranch + " (" + (Get-BranchLabel $nowBranch) + "). Dashboard: " + $Api)
        if ($Branch -eq $FixedBranch) {
            Write-Detail 'Run Acts 1 to 4 again on this code: same commands, different numbers.'
        }
    } else {
        Write-Detail "The containers started but the dashboard is not answering yet. Run: .\demo.ps1 status"
    }
}

function Invoke-Verify {
    Assert-Docker
    $null = Assert-Stack
    $kafkaCheck = Join-Path (Get-Location) 'engine/scripts/kill-engine.js'
    if (Test-Path $kafkaCheck) {
        Write-Step 'Checking the last 30 minutes: every alert that fired should have exactly one notification.'
        Invoke-Compose @('exec', '-T', 'engine', 'node', 'scripts/kill-engine.js', 'verify', '--since-minutes', '30')
        return
    }

    Write-Step 'Checking the last 30 minutes: every alert that fired should have exactly one notification.'
    $sql = "with w as (select id from alerts where triggered_at > now() - interval '30 minutes'), c as (select w.id, count(n.id) as hits from w left join notifications n on n.alert_id = w.id group by w.id) select (select count(*) from w) as triggered, (select coalesce(sum(hits), 0) from c) as notifications, (select count(*) from c where hits = 0) as missing, (select count(*) from c where hits > 1) as duplicated;"
    $raw = & docker compose exec -T postgres psql -U stock -d stock_alerts -t -A -F ',' -c $sql
    if ($LASTEXITCODE -ne 0) { Stop-With 'The check could not run. Is the postgres service up?' }
    $line = @($raw | Where-Object { $_ -and ($_ -match ',') })
    if ($line.Count -eq 0) { Stop-With 'The check returned nothing. Is the postgres service up?' }
    $parts = ([string]$line[0]).Trim() -split ','
    $triggered = [int]$parts[0]
    $notifications = [int]$parts[1]
    $missing = [int]$parts[2]
    $duplicated = [int]$parts[3]

    Write-Detail "alerts that fired: $triggered"
    Write-Detail "notifications written: $notifications"
    if ($triggered -eq 0) {
        Write-Step 'No alert fired in the last 30 minutes, so there is nothing to compare yet.'
        return
    }
    if (($missing -eq 0) -and ($duplicated -eq 0)) {
        if ($triggered -eq 1) {
            Write-Step 'PASS: the 1 alert that fired produced exactly one notification.'
        } else {
            Write-Step "PASS: all $triggered alerts that fired produced exactly one notification each."
        }
        return
    }
    Write-Detail "alerts with no notification: $missing"
    Write-Detail "alerts with more than one notification: $duplicated"
    Stop-With 'FAIL: the notification path did not deliver exactly once.'
}

function Invoke-Status {
    Assert-Docker
    $branch = Get-Branch
    Write-Step ("Branch: " + $branch + " (" + (Get-BranchLabel $branch) + ")")
    $running = Get-RunningServices
    if ($running.Count -eq 0) {
        Write-Detail 'Nothing is running. Start it with: .\demo.ps1 up'
        return
    }
    Write-Detail ("Running: " + ($running -join ', '))

    $state = Get-DashboardState
    if (-not $state) {
        Write-Detail "The dashboard is not answering at $Api. The api container may still be starting."
        return
    }

    $pg = $state.postgres
    if ($pg) {
        Write-Detail ("Alerts: " + $pg.alerts_active + " active, " + $pg.alerts_triggered + " triggered; notifications: " + $pg.notifications_total)
    }
    if ($state.redis -and $state.redis.up) {
        Write-Detail 'Redis: up'
    } else {
        Write-Detail 'Redis: down (that is the point of Act 2, and the counters go n/a)'
    }

    $engine = $null
    if ($state.redis) { $engine = $state.redis.engine }
    if (-not $engine) {
        Write-Detail 'The engine has not reported its numbers yet. It writes them once a second.'
        return
    }
    $engines = 1
    if ($engine.instances) { $engines = $engine.instances }
    Write-Detail ("Prices: " + $engine.prices_per_sec + " per second from $engines engine(s)")
    if ($engine.broker -eq 'kafka') {
        Write-Detail ("Kafka lag: engine " + $engine.lag_engine + ", notifier " + $engine.lag_notifier + ", cache " + $engine.lag_cache_writer + "; group partitions " + $engine.partitions_engine)
    } elseif ($null -ne $engine.lag_ms) {
        Write-Detail ("Engine lag: " + $engine.lag_ms + " ms")
    }
    Write-Detail ("Engine busy: " + $engine.busy_pct + "% (cpu " + $engine.cpu_pct + "% of a core, all engines)")
}

function Show-Help {
    Write-Host ''
    Write-Host 'demo.ps1 - short commands for the demo' -ForegroundColor Cyan
    Write-Host ''
    Write-Host '  .\demo.ps1 status              branch, running services, prices/sec and lag'
    Write-Host '  .\demo.ps1 up                  start the stack (keeps the data)'
    Write-Host '  .\demo.ps1 down                stop the stack (keeps the data and the benchmark rows)'
    Write-Host '  .\demo.ps1 reset               full wipe, deletes the recorded benchmark runs'
    Write-Host '  .\demo.ps1 redis stop|start|status'
    Write-Host '  .\demo.ps1 alert AAPL 190 above    create an alert (symbol defaults to AAPL)'
    Write-Host '  .\demo.ps1 replay 10           replay the newest AAPL trigger ten times'
    Write-Host '  .\demo.ps1 load                the T2 load test'
    Write-Host '  .\demo.ps1 load-clean          remove the load-test alerts'
    Write-Host '  .\demo.ps1 naive               switch to phase-2-broken, keeping the benchmark rows'
    Write-Host '  .\demo.ps1 fixed               switch to phase-3-fixed, keeping the benchmark rows'
    Write-Host '  .\demo.ps1 verify              every alert that fired produced exactly one notification'
    Write-Host '  .\demo.ps1 outbox              the outbox rows, to show a delivery still waiting'
    Write-Host ''
}

switch ($Command.ToLower()) {
    'up' { Invoke-Up }
    'down' { Invoke-Down }
    'reset' { Invoke-Reset }
    'redis' { Invoke-Redis $Arg1 }
    'alert' { Invoke-Alert $Arg1 $Arg2 $Arg3 }
    'replay' { Invoke-Replay $Arg1 }
    'load' { Invoke-Load }
    'load-clean' { Invoke-Load -Clean }
    'naive' { Invoke-Switch $NaiveBranch 'the naive baseline' }
    'fixed' { Invoke-Switch $FixedBranch 'the fixed version' }
    'verify' { Invoke-Verify }
    'outbox' { Invoke-Outbox }
    'status' { Invoke-Status }
    'help' { Show-Help }
    default {
        Write-Host "Unknown command '$Command'." -ForegroundColor Red
        Show-Help
        exit 1
    }
}
