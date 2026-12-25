[CmdletBinding()]
param(
    # all = application exe + NSIS setup exe + MSI, app = application exe only
    [ValidateSet('all', 'app', 'nsis', 'msi')]
    [string]$Target = 'all',
    [switch]$RefreshDependencies,
    [switch]$NoPublish
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Text)
    Write-Host ''
    Write-Host "==> $Text" -ForegroundColor Cyan
}

function Quote-ProcessArgument {
    param([string]$Value)
    return '"' + ($Value -replace '"', '\"') + '"'
}

$RepoRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$SrcTauriDir = Join-Path $RepoRoot 'src-tauri'
$ConfigPath = Join-Path $SrcTauriDir 'tauri.conf.json'
$Config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$ProductName = [string]$Config.productName
$Version = [string]$Config.version
$BinaryName = [string]$Config.mainBinaryName
if ([string]::IsNullOrWhiteSpace($BinaryName)) { $BinaryName = $ProductName }
if ([string]::IsNullOrWhiteSpace($ProductName) -or [string]::IsNullOrWhiteSpace($Version)) {
    throw "productName and version must be set in $ConfigPath"
}

Write-Host "Study Questions Windows builder"
Write-Host "Repository : $RepoRoot"
Write-Host "Product    : $ProductName $Version"
Write-Host "Target     : $Target"

# Prefer the repository-local Rust toolchain when it exists, otherwise use the
# cargo/rustc already available on PATH.
$LocalCargoHome = Join-Path $RepoRoot '.toolchains\cargo'
$LocalRustupHome = Join-Path $RepoRoot '.toolchains\rustup'
$LocalCargoBin = Join-Path $LocalCargoHome 'bin'
if ((Test-Path -LiteralPath (Join-Path $LocalCargoBin 'cargo.exe')) -and
    (Test-Path -LiteralPath $LocalRustupHome)) {
    $env:CARGO_HOME = $LocalCargoHome
    $env:RUSTUP_HOME = $LocalRustupHome
    $env:Path = "$LocalCargoBin;$env:Path"
    Write-Host "Rust       : bundled toolchain under .toolchains"
}

$Cargo = Get-Command 'cargo.exe' -ErrorAction SilentlyContinue
if (-not $Cargo) { throw 'cargo.exe was not found. Install Rust (MSVC toolchain) or restore the local .toolchains directory.' }
$Node = Get-Command 'node.exe' -ErrorAction SilentlyContinue
if (-not $Node) { throw 'node.exe was not found. Install Node.js 20 or newer.' }
$Npm = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
if (-not $Npm) { $Npm = Get-Command 'npm' -ErrorAction SilentlyContinue }
if (-not $Npm) { throw 'npm was not found. Install Node.js 20 or newer.' }

Write-Host ("Node       : " + (& $Node.Source --version))
Write-Host ("npm        : " + $Npm.Source)
Write-Host ("Cargo      : " + (& $Cargo.Source --version))

# MSVC link.exe and the NSIS/WiX tools need a stable, writable temp directory.
# Use a workspace-local folder so short-lived host temp paths cannot break a
# long release link or archive step.
$BuildTempDir = Join-Path $RepoRoot '.toolchains\tmp\build-windows'
[void](New-Item -ItemType Directory -Force -Path $BuildTempDir)
$TempDir = Join-Path $BuildTempDir 'logs'
[void](New-Item -ItemType Directory -Force -Path $TempDir)
$env:TEMP = $BuildTempDir
$env:TMP = $BuildTempDir
$env:TMPDIR = $BuildTempDir
$WixRoot = Join-Path $SrcTauriDir 'target\release\wix\x64'
$SeedProcess = $null
$SeedLaunched = $false
$SeedOut = Join-Path $TempDir 'webview2-seed.out.log'
$SeedErr = Join-Path $TempDir 'webview2-seed.err.log'
$BuildStarted = Get-Date

function Stop-SeedProcess {
    if ($null -ne $script:SeedProcess) {
        try {
            if (-not $script:SeedProcess.HasExited) {
                $script:SeedProcess.Kill()
                $script:SeedProcess.WaitForExit(3000) | Out-Null
            }
        } catch {
            # The watcher may already have exited; nothing else needs cleanup.
        }
    }
}

function Get-TrimmedLogText {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    $Raw = Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue
    if ($null -eq $Raw) { return '' }
    return ([string]$Raw).Trim()
}

function Get-Sha256Hex {
    param([string]$Path)
    # Use the .NET implementation directly: Windows PowerShell 5.1 may not
    # expose the Get-FileHash cmdlet when the parent shell uses a PS7 module path.
    $Stream = [IO.File]::OpenRead($Path)
    try {
        $Sha = [Security.Cryptography.SHA256]::Create()
        try {
            $Bytes = $Sha.ComputeHash($Stream)
        } finally {
            $Sha.Dispose()
        }
    } finally {
        $Stream.Dispose()
    }
    return ([BitConverter]::ToString($Bytes) -replace '-', '').ToLowerInvariant()
}

try {
    Push-Location -LiteralPath $RepoRoot
    try {
        $CliMarker = Join-Path $RepoRoot 'node_modules\@tauri-apps\cli'
        if ($RefreshDependencies -or -not (Test-Path -LiteralPath $CliMarker)) {
            Write-Step 'Installing locked npm dependencies (npm ci)'
            & $Npm.Source ci
            if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE" }
        } else {
            Write-Host 'Dependencies: existing node_modules (use -RefreshDependencies to run npm ci)'
        }

        $BuildArgs = @('run', 'tauri', '--', 'build')
        switch ($Target) {
            'app'  { $BuildArgs += '--no-bundle' }
            'nsis' { $BuildArgs += @('--bundles', 'nsis') }
            'msi'  { $BuildArgs += @('--bundles', 'msi') }
        }

        # Tauri removes target/release/wix/x64 right before resolving the
        # offline WebView2 payload. A tiny watcher stages the local payload as
        # soon as the fresh directory appears, which keeps MSI builds reliable
        # on slow or offline networks. Without a local payload Tauri handles
        # its normal cache/download path.
        if ($Target -eq 'all' -or $Target -eq 'msi') {
            $Payload = $null
            if ($env:STUDY_WEBVIEW2_RUNTIME -and (Test-Path -LiteralPath $env:STUDY_WEBVIEW2_RUNTIME)) {
                $Payload = (Resolve-Path -LiteralPath $env:STUDY_WEBVIEW2_RUNTIME).Path
            }
            if (-not $Payload) {
                $WorkspacePayload = Join-Path $RepoRoot '.toolchains\webview2-cache\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
                if (Test-Path -LiteralPath $WorkspacePayload) { $Payload = $WorkspacePayload }
            }
            $TauriCacheRoot = Join-Path $env:LOCALAPPDATA 'tauri\x64'
            $Guid = 'dce095bb-66f3-4fd6-b0f0-fe4592ee7bc4'
            if (Test-Path -LiteralPath $TauriCacheRoot) {
                $CachedDirectories = @(Get-ChildItem -LiteralPath $TauriCacheRoot -Directory -ErrorAction SilentlyContinue)
                $CachedDirectory = $CachedDirectories | Where-Object {
                    Test-Path -LiteralPath (Join-Path $_.FullName 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe')
                } | Select-Object -First 1
                if (-not $CachedDirectory) {
                    $CachedDirectory = $CachedDirectories | Select-Object -First 1
                }
                if ($CachedDirectory) {
                    $Guid = $CachedDirectory.Name
                    if (-not $Payload) {
                        $CachedPayload = Join-Path $CachedDirectory.FullName 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
                        if (Test-Path -LiteralPath $CachedPayload) { $Payload = $CachedPayload }
                    }
                }
            }
            $Python = Get-Command 'python.exe' -ErrorAction SilentlyContinue
            $Seeder = Join-Path $RepoRoot 'scripts\seed-webview2-wix.py'
            if ($Payload -and $Python -and (Test-Path -LiteralPath $Seeder)) {
                Remove-Item -LiteralPath $SeedOut, $SeedErr -Force -ErrorAction SilentlyContinue
                $SeedArgLine = @(
                    '-u', $Seeder,
                    '--wix-root', $WixRoot,
                    '--payload', $Payload,
                    '--guid', $Guid,
                    '--timeout', '900'
                ) | ForEach-Object { Quote-ProcessArgument ([string]$_) }
                $SeedProcess = Start-Process -FilePath $Python.Source -ArgumentList ($SeedArgLine -join ' ') -PassThru -WindowStyle Hidden -RedirectStandardOutput $SeedOut -RedirectStandardError $SeedErr
                $SeedLaunched = $true
                Write-Host 'WebView2   : local offline payload will be staged after Tauri cleans the WiX directory'
            } else {
                Write-Host 'WebView2   : no local payload watcher; Tauri will use its cache or download the runtime'
            }
        }

        Write-Step ("Building with: npm " + ($BuildArgs -join ' '))
        & $Npm.Source @BuildArgs
        $BuildCode = $LASTEXITCODE
        if ($BuildCode -ne 0) {
            if ($SeedLaunched -and (Test-Path -LiteralPath $SeedErr)) {
                $SeedErrorText = Get-TrimmedLogText -Path $SeedErr
                if ($SeedErrorText) { Write-Host "WebView2 watcher: $SeedErrorText" -ForegroundColor Yellow }
            }
            throw "Tauri build failed with exit code $BuildCode"
        }
    } finally {
        Pop-Location
        if ($SeedProcess) {
            if (-not $SeedProcess.HasExited) { Start-Sleep -Milliseconds 250 }
            if (-not $SeedProcess.HasExited) { Stop-SeedProcess }
        }
    }

    if ($SeedLaunched -and (Test-Path -LiteralPath $SeedOut)) {
        $SeedText = Get-TrimmedLogText -Path $SeedOut
        if ($SeedText) { Write-Host "WebView2   : $SeedText" }
    }

    $ReleaseRoot = Join-Path $SrcTauriDir 'target\release'
    $AppExe = Join-Path $ReleaseRoot ($BinaryName + '.exe')
    if (-not (Test-Path -LiteralPath $AppExe)) { throw "Expected application executable is missing: $AppExe" }
    $AppInfo = (Get-Item -LiteralPath $AppExe).VersionInfo
    Write-Host ("Application: $AppExe ($($AppInfo.FileVersion))")

    $Artifacts = @()
    if ($Target -eq 'all' -or $Target -eq 'nsis') {
        $NsisDir = Join-Path $ReleaseRoot 'bundle\nsis'
        $NsisFile = Get-ChildItem -LiteralPath $NsisDir -File -Filter ("*_" + $Version + "_*-setup.exe") -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $NsisFile) { throw "NSIS installer for $Version was not found in $NsisDir" }
        $Artifacts += [pscustomobject]@{ Kind = 'NSIS'; Path = $NsisFile.FullName; Name = $NsisFile.Name }
    }
    if ($Target -eq 'all' -or $Target -eq 'msi') {
        $MsiDir = Join-Path $ReleaseRoot 'bundle\msi'
        $MsiFile = Get-ChildItem -LiteralPath $MsiDir -File -Filter ("*_" + $Version + "_*.msi") -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $MsiFile) { throw "MSI installer for $Version was not found in $MsiDir" }
        $Artifacts += [pscustomobject]@{ Kind = 'MSI'; Path = $MsiFile.FullName; Name = $MsiFile.Name }
    }

    if ($NoPublish -or $Artifacts.Count -eq 0) {
        Write-Step 'Build outputs'
        foreach ($Artifact in $Artifacts) { Write-Host ("{0}: {1}" -f $Artifact.Kind, $Artifact.Path) }
    } else {
        Write-Step "Publishing installers to release"
        $ReleaseDir = Join-Path $RepoRoot 'release'
        [void](New-Item -ItemType Directory -Force -Path $ReleaseDir)
        $ChecksumPath = Join-Path $ReleaseDir 'SHA256SUMS.txt'
        $ChecksumLines = New-Object 'System.Collections.Generic.List[string]'
        if (Test-Path -LiteralPath $ChecksumPath) {
            foreach ($Line in [IO.File]::ReadAllLines($ChecksumPath)) { $ChecksumLines.Add($Line) }
        }
        $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

        function Set-ChecksumLine {
            param([string]$FileName, [string]$Hash)
            $Value = $Hash.ToLowerInvariant() + '  ' + $FileName
            for ($Index = 0; $Index -lt $ChecksumLines.Count; $Index++) {
                if ($ChecksumLines[$Index].EndsWith('  ' + $FileName)) {
                    $ChecksumLines[$Index] = $Value
                    return
                }
            }
            $ChecksumLines.Add($Value)
        }

        $PublishedNsisName = $null
        foreach ($Artifact in $Artifacts) {
            $Destination = Join-Path $ReleaseDir $Artifact.Name
            Copy-Item -LiteralPath $Artifact.Path -Destination $Destination -Force
            $Hash = Get-Sha256Hex -Path $Destination
            Set-ChecksumLine $Artifact.Name $Hash
            Write-Host ("{0}: {1}  sha256={2}" -f $Artifact.Kind, $Destination, $Hash)
            if ($Artifact.Kind -eq 'NSIS') { $PublishedNsisName = $Artifact.Name }
        }

        if ($PublishedNsisName) {
            # Keep the one-click helper aimed at the newly published NSIS exe.
            $LauncherTemplate = @'
@echo off
setlocal EnableExtensions
set "INSTALLER=%~dp0__INSTALLER__"
if not exist "%INSTALLER%" (
  echo Installer file not found next to this script.
  pause
  exit /b 1
)
set "SAFE_TEMP=%LOCALAPPDATA%\Temp\StudyQuestionsInstaller"
if defined STUDY_QUESTIONS_TEMP set "SAFE_TEMP=%STUDY_QUESTIONS_TEMP%"
if not exist "%SAFE_TEMP%" mkdir "%SAFE_TEMP%"
if not exist "%SAFE_TEMP%" (
  echo Could not create the temporary folder: %SAFE_TEMP%
  pause
  exit /b 1
)
set "TEMP=%SAFE_TEMP%"
set "TMP=%SAFE_TEMP%"
set "TMPDIR=%SAFE_TEMP%"
echo Starting installer with temporary folder: %SAFE_TEMP%
start "" /wait "%INSTALLER%" %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  echo Installer exited with code %CODE%.
  pause
)
exit /b %CODE%
'@
            $LauncherName = -join ([char[]]@(0x4E00, 0x952E, 0x5B89, 0x88C5) + [char]0x2E + [char[]]'cmd')
            $LauncherPath = Join-Path $ReleaseDir $LauncherName
            $LauncherText = $LauncherTemplate.Replace('__INSTALLER__', $PublishedNsisName).TrimStart()
            $LauncherText = ($LauncherText -replace "`r?`n", "`r`n") + "`r`n"
            [IO.File]::WriteAllText($LauncherPath, $LauncherText, $Utf8NoBom)
            $LauncherHash = Get-Sha256Hex -Path $LauncherPath
            Set-ChecksumLine $LauncherName $LauncherHash
            Write-Host ("Launcher   : {0} -> {1}" -f $LauncherPath, $PublishedNsisName)
        }
        [IO.File]::WriteAllLines($ChecksumPath, $ChecksumLines.ToArray(), $Utf8NoBom)
        Write-Host "Checksums  : $ChecksumPath"
    }

    Write-Step 'Build complete'
    $Elapsed = (Get-Date) - $BuildStarted
    Write-Host ("Elapsed: {0:N0}s" -f $Elapsed.TotalSeconds)
} finally {
    Stop-SeedProcess
}
