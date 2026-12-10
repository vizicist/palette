param(
    [switch]$DryRun,
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]]$StartArguments = @()
)

$ErrorActionPreference = 'Stop'

function Get-DoitHash($Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)) }
    finally { $sha.Dispose(); $stream.Dispose() }
}

function Get-DoitPlan($SourceRoot, $InstallRoot, $DataRoot, $DataName) {
    $version = (Get-Content -LiteralPath (Join-Path $SourceRoot 'VERSION') -Raw).Trim()
    $variant = if ($env:PALETTE_MMTT -eq 'kinect') { '_with_kinect' } else { '' }
    $packages = @(
        @{ Kind = 'app'; File = "palette_${version}_win_setup${variant}.exe";
           Receipt = Join-Path $InstallRoot 'uninstall.exe.json' },
        @{ Kind = 'data'; File = "palette_${version}_data_${DataName}.exe";
           Receipt = Join-Path $DataRoot "data_$DataName\uninstall_data_$DataName.exe.json" }
    )
    $installers = @(foreach ($package in $packages) {
        $path = Join-Path $SourceRoot "release\$($package.File)"
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $artifact = Get-Item -LiteralPath $path
        $receipt = Get-Item -LiteralPath $package.Receipt -ErrorAction SilentlyContinue
        if (!$receipt -or $artifact.LastWriteTimeUtc -gt $receipt.LastWriteTimeUtc) {
            [pscustomobject]@{ Kind = $package.Kind; Path = $artifact.FullName;
                Modified = $artifact.LastWriteTimeUtc }
        }
    })
    $appPackage = $installers | Where-Object Kind -eq 'app'
    $candidates = @{}
    foreach ($name in @('palette', 'palette_engine', 'palette_monitor', 'palette_chat', 'palette_hub')) {
        $path = Join-Path $SourceRoot "cmd\$name\$name.exe"
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $candidates["bin\$name.exe"] = Get-Item -LiteralPath $path
        }
    }
    # build_bin produces a staging tree. If build_data replaced it, the
    # ready app installer above still contains those compiled binaries.
    foreach ($folder in @('bin', 'ffgl')) {
        $stage = Join-Path $SourceRoot "build\windows\ship\$folder"
        foreach ($file in @(Get-ChildItem -LiteralPath $stage -File -ErrorAction SilentlyContinue)) {
            $key = "$folder\$($file.Name)"
            if (!$candidates.ContainsKey($key) -or $file.LastWriteTimeUtc -gt $candidates[$key].LastWriteTimeUtc) {
                $candidates[$key] = $file
            }
        }
    }
    $ffgl = Join-Path $SourceRoot 'ffgl\binaries\x64\Release'
    foreach ($file in @(Get-ChildItem -LiteralPath $ffgl -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like 'Palette*.dll' -or $_.Name -like 'Palette*.pdb' })) {
        $key = "ffgl\$($file.Name)"
        if (!$candidates.ContainsKey($key) -or $file.LastWriteTimeUtc -gt $candidates[$key].LastWriteTimeUtc) {
            $candidates[$key] = $file
        }
    }
    $copies = @(foreach ($key in @($candidates.Keys | Sort-Object)) {
        $source = $candidates[$key]
        # A package already contains earlier outputs. Overlay only a build
        # that was produced after the package.
        if ($appPackage -and $source.LastWriteTimeUtc -le $appPackage.Modified) { continue }
        $target = Join-Path $InstallRoot $key
        $installed = Get-Item -LiteralPath $target -ErrorAction SilentlyContinue
        if ($installed -and $source.LastWriteTimeUtc -le $installed.LastWriteTimeUtc) { continue }
        if ($installed -and (Get-DoitHash $source.FullName) -eq
                (Get-DoitHash $target)) { continue }
        [pscustomobject]@{ Source = $source.FullName; Target = $target; Relative = $key }
    })
    [pscustomobject]@{ Installers = $installers; Copies = $copies }
}

function Backup-DoitData($SourceRoot, $DataPath, $BackupRoot) {
    # Keep existing presets/configuration; data packages may add new defaults.
    # Browser profiles and venue videos are not installer payloads.
    $paths = @{}
    foreach ($path in @(Get-ChildItem -LiteralPath (Join-Path $DataPath 'saved') -File -Recurse -ErrorAction SilentlyContinue) +
            @(Get-ChildItem -LiteralPath (Join-Path $DataPath 'config') -File -ErrorAction SilentlyContinue)) {
        $paths[$path.FullName] = $path
    }
    $sourceData = Join-Path $SourceRoot (Split-Path $DataPath -Leaf)
    foreach ($path in @(Get-ChildItem -LiteralPath (Join-Path $sourceData 'config') -File -Recurse -ErrorAction SilentlyContinue)) {
        $relative = $path.FullName.Substring($sourceData.Length + 1)
        if ($relative -like 'config\chrome\*' -or
                ($relative -like 'config\attractmode_videos\*' -and $path.Name -ne 'README.md')) { continue }
        $target = Join-Path $DataPath $relative
        if (Test-Path -LiteralPath $target -PathType Leaf) { $paths[$target] = Get-Item -LiteralPath $target }
    }
    $records = @(foreach ($path in $paths.Values) {
        $relative = $path.FullName.Substring($DataPath.Length + 1)
        $backup = Join-Path $BackupRoot "data\$relative"
        New-Item -ItemType Directory -Path (Split-Path $backup) -Force | Out-Null
        Copy-Item -LiteralPath $path.FullName -Destination $backup
        $hash = Get-DoitHash $path.FullName
        if ((Get-DoitHash $backup) -ne $hash) { throw "Backup verification failed: $relative" }
        [pscustomobject]@{ Target = $path.FullName; Backup = $backup; Hash = $hash }
    })
    $records | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $BackupRoot 'data-manifest.json')
    return $records
}

function Restore-DoitData($Records) {
    foreach ($record in $Records) {
        if (!(Test-Path -LiteralPath $record.Target -PathType Leaf) -or
                (Get-DoitHash $record.Target) -ne $record.Hash) {
            New-Item -ItemType Directory -Path (Split-Path $record.Target) -Force | Out-Null
            Copy-Item -LiteralPath $record.Backup -Destination $record.Target -Force
        }
        if ((Get-DoitHash $record.Target) -ne $record.Hash) {
            throw "Data restoration failed: $($record.Target)"
        }
    }
}

function Get-DoitAction($Plan, [bool]$Running) {
    if ($Plan.Installers.Count -gt 0 -or $Plan.Copies.Count -gt 0) { return 'update' }
    if ($Running) { return 'none' }
    return 'start'
}

# Dot-sourcing exposes the planner/helpers without starting deployment.
if ($MyInvocation.InvocationName -eq '.') { return }

try {
    $sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
    $installRoot = if ($env:PALETTE) { $env:PALETTE } else { Join-Path $env:LOCALAPPDATA 'Programs\Palette' }
    $dataRoot = if ($env:PALETTE_DATAROOT) { $env:PALETTE_DATAROOT } else { Join-Path $env:LOCALAPPDATA 'Palette' }
    $dataName = if ($env:PALETTE_DATA) { $env:PALETTE_DATA } else { 'default' }
    $installRoot = [IO.Path]::GetFullPath($installRoot).TrimEnd('\')
    $dataRoot = [IO.Path]::GetFullPath($dataRoot).TrimEnd('\')
    $dataPath = Join-Path $dataRoot "data_$dataName"
    $cli = Join-Path $installRoot 'bin\palette.exe'
    $plan = Get-DoitPlan $sourceRoot $installRoot $dataRoot $dataName
    $engine = Join-Path $installRoot 'bin\palette_engine.exe'
    $running = @(Get-Process -Name palette_engine -ErrorAction SilentlyContinue | Where-Object Path -eq $engine).Count -gt 0
    $action = Get-DoitAction $plan $running
    foreach ($package in $plan.Installers) { Write-Host "Install rebuilt $($package.Kind) package: $($package.Path)" }
    foreach ($copy in $plan.Copies) { Write-Host "Update $($copy.Relative) from $($copy.Source)" }
    if ($DryRun) {
        Write-Host "Action: $action"
        Write-Host 'Dry run: no files or running processes changed.'
        exit 0
    }
    if ($action -eq 'none') {
        Write-Host 'Palette is up to date and already running.'
        exit 0
    }
    if ($action -eq 'update') {
        if (Test-Path -LiteralPath $cli) {
            Write-Host 'Stopping Palette...'
            & $cli stop
            if ($LASTEXITCODE -ne 0) { throw 'Could not stop Palette.' }
        }
        $backupRoot = Join-Path $dataRoot ('backups\doit-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ'))
        New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
        foreach ($package in $plan.Installers) {
            $records = @()
            if ($package.Kind -eq 'data' -and (Test-Path -LiteralPath $dataPath)) {
                $records = @(Backup-DoitData $sourceRoot $dataPath $backupRoot)
            }
            try {
                $arguments = @('--quiet', '--install-root', ('"' + $installRoot + '"'),
                    '--data-root', ('"' + $dataRoot + '"'))
                $process = Start-Process -FilePath $package.Path -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
                if ($process.ExitCode -ne 0) { throw "Installer failed: $($package.Path) (exit $($process.ExitCode))" }
            } finally {
                Restore-DoitData $records
            }
        }
        foreach ($copy in $plan.Copies) {
            if (Test-Path -LiteralPath $copy.Target) {
                $backup = Join-Path $backupRoot "app\$($copy.Relative)"
                New-Item -ItemType Directory -Path (Split-Path $backup) -Force | Out-Null
                Copy-Item -LiteralPath $copy.Target -Destination $backup
            }
            New-Item -ItemType Directory -Path (Split-Path $copy.Target) -Force | Out-Null
            Copy-Item -LiteralPath $copy.Source -Destination $copy.Target -Force
            if ((Get-DoitHash $copy.Source) -ne (Get-DoitHash $copy.Target)) {
                throw "Copy verification failed: $($copy.Relative)"
            }
        }
        Write-Host "Backups: $backupRoot"
    }
    if (!(Test-Path -LiteralPath $cli)) { throw 'Palette is not installed and no rebuilt app package was found. Run doitall first.' }
    Write-Host 'Starting Palette...'
    $monitor = Join-Path $installRoot 'bin\palette_monitor.exe'
    $monitorRunning = @(Get-Process -Name palette_monitor -ErrorAction SilentlyContinue | Where-Object Path -eq $monitor).Count -gt 0
    if ($StartArguments.Count -eq 0 -and $monitorRunning) {
        & $cli start engine
    } else {
        & $cli start @StartArguments
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not start Palette.' }
    Write-Host 'Done.'
    exit 0
} catch {
    Write-Error $_ -ErrorAction Continue
    exit 1
}
