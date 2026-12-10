$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\doit.ps1"

function Assert-Doit($Condition, $Message) {
    if (!$Condition) { throw $Message }
}

$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('palette-doit-test-' + [guid]::NewGuid())
$source = Join-Path $testRoot 'source'
$installed = Join-Path $testRoot 'installed'
$dataRoot = Join-Path $testRoot 'data'
$time = [DateTime]::UtcNow.AddHours(-1)
function Write-Fixture($Path, $Text, $Offset = 0) {
    New-Item -ItemType Directory -Path (Split-Path $Path) -Force | Out-Null
    Set-Content -LiteralPath $Path -Value $Text
    (Get-Item -LiteralPath $Path).LastWriteTimeUtc = $time.AddMinutes($Offset)
}

try {
    Write-Fixture (Join-Path $source 'VERSION') 'test'
    $empty = Get-DoitPlan $source $installed $dataRoot 'default'
    Assert-Doit ($empty.Copies.Count -eq 0 -and $empty.Installers.Count -eq 0) 'An empty build must not install anything'
    Assert-Doit ((Get-DoitAction $empty $false) -eq 'start') 'A stopped Palette must start even without updates'
    Assert-Doit ((Get-DoitAction $empty $true) -eq 'none') 'An unchanged running Palette must be left alone'

    $builtEngine = Join-Path $source 'cmd\palette_engine\palette_engine.exe'
    $installedEngine = Join-Path $installed 'bin\palette_engine.exe'
    Write-Fixture $installedEngine 'old'
    Write-Fixture $builtEngine 'new' 2
    $plan = Get-DoitPlan $source $installed $dataRoot 'default'
    Assert-Doit ($plan.Copies.Count -eq 1) 'A rebuilt standalone engine must install'
    Assert-Doit ((Get-DoitAction $plan $true) -eq 'update') 'Updates must restart a running Palette'
    Write-Fixture $installedEngine 'new'
    Assert-Doit ((Get-DoitPlan $source $installed $dataRoot 'default').Copies.Count -eq 0) 'Identical output must not trigger a restart'
    Write-Fixture $installedEngine 'newer local build' 5
    Assert-Doit ((Get-DoitPlan $source $installed $dataRoot 'default').Copies.Count -eq 0) 'An older output must not downgrade the installation'

    $variant = if ($env:PALETTE_MMTT -eq 'kinect') { '_with_kinect' } else { '' }
    $package = Join-Path $source "release\palette_test_win_setup${variant}.exe"
    Write-Fixture $package 'package' 10
    $plan = Get-DoitPlan $source $installed $dataRoot 'default'
    Assert-Doit ($plan.Installers.Count -eq 1 -and $plan.Copies.Count -eq 0) 'A ready app installer must supersede its older build outputs'
    Write-Fixture $builtEngine 'build after package' 12
    Assert-Doit ((Get-DoitPlan $source $installed $dataRoot 'default').Copies.Count -eq 1) 'A build newer than the app package must overlay it'
    Write-Fixture (Join-Path $installed 'uninstall.exe.json') '{}' 15
    Write-Fixture $installedEngine 'build after package' 12
    $plan = Get-DoitPlan $source $installed $dataRoot 'default'
    Assert-Doit ($plan.Installers.Count -eq 0 -and $plan.Copies.Count -eq 0) 'Already installed artifacts must not reinstall'

    Write-Fixture (Join-Path $source 'release\palette_test_data_default.exe') 'data package' 10
    Assert-Doit ((Get-DoitPlan $source $installed $dataRoot 'default').Installers.Count -eq 1) 'A rebuilt active-data package must install'
    Write-Fixture (Join-Path $dataRoot 'data_default\uninstall_data_default.exe.json') '{}' 15
    Assert-Doit ((Get-DoitPlan $source $installed $dataRoot 'default').Installers.Count -eq 0) 'An installed data package must not reinstall'

    $data = Join-Path $dataRoot 'data_default'
    $config = Join-Path $data 'config\paramdefs.json'
    $preset = Join-Path $data 'saved\visual\Custom.json'
    $newPreset = Join-Path $data 'saved\visual\New.json'
    Write-Fixture (Join-Path $source 'data_default\config\paramdefs.json') 'shipped configuration'
    Write-Fixture $config 'local configuration'
    Write-Fixture $preset 'custom preset'
    $backup = Join-Path $testRoot 'backup'
    $records = @(Backup-DoitData $source $data $backup)
    Write-Fixture $config 'replaced configuration'
    Write-Fixture $preset 'replaced preset'
    Write-Fixture $newPreset 'new default'
    Restore-DoitData $records
    Assert-Doit ((Get-Content -LiteralPath $config -Raw).Trim() -eq 'local configuration') 'Existing configuration must survive a data install'
    Assert-Doit ((Get-Content -LiteralPath $preset -Raw).Trim() -eq 'custom preset') 'Existing custom presets must survive a data install'
    Assert-Doit ((Get-Content -LiteralPath $newPreset -Raw).Trim() -eq 'new default') 'New default presets must remain installed'
    Write-Host 'doit workflow regressions passed.'
} finally {
    $resolvedTest = [IO.Path]::GetFullPath($testRoot)
    $resolvedTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ((Split-Path $resolvedTest) -ne $resolvedTemp -or (Split-Path $resolvedTest -Leaf) -notlike 'palette-doit-test-*') {
        throw 'Refusing to remove an unexpected test directory'
    }
    if (Test-Path -LiteralPath $resolvedTest) { Remove-Item -LiteralPath $resolvedTest -Recurse -Force }
}
