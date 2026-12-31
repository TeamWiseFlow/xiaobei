# Shared Windows preflight. Only installation-owned portable tools are added to PATH.
function Add-XiaobeiWindowsToolPaths([string]$Root) {
    # Git's bin/bash.exe sets up its own MSYS PATH; usr/bin would shadow Windows tools.
    $paths = @('tools\git\cmd', 'tools\git\bin', 'tools\ffmpeg\bin') |
        ForEach-Object { Join-Path $Root $_ } | Where-Object { Test-Path $_ -PathType Container }
    $env:PATH = (@($paths) + @($env:PATH -split ';') | Select-Object -Unique) -join ';'
}

function Find-XiaobeiWindowsBash([string]$Root) {
    $candidates = @((Join-Path $Root 'tools\git\bin\bash.exe'))
    $git = Get-Command git -ErrorAction SilentlyContinue
    if ($git) { $candidates += (Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe') }
    foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if ($base) {
            $candidates += (Join-Path $base 'Git\bin\bash.exe')
            $candidates += (Join-Path $base 'Programs\Git\bin\bash.exe')
        }
    }
    $inPath = Get-Command bash -ErrorAction SilentlyContinue
    if ($inPath) { $candidates += $inPath.Source }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path $candidate -PathType Leaf)) { continue }
        $previous = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            # WSL bash accepts this probe but lacks MSYS/cygpath and cannot run our Windows tools.
            $output = & $candidate --noprofile --norc -c 'case "$OSTYPE" in msys*) command -v cygpath >/dev/null && echo __xiaobei_bash_ok__ ;; *) exit 1 ;; esac' 2>&1 | Out-String
            if ($LASTEXITCODE -eq 0 -and $output.Contains('__xiaobei_bash_ok__')) { return $candidate }
        } catch { } finally { $ErrorActionPreference = $previous }
    }
    return $null
}

function Test-XiaobeiWindowsFFmpeg {
    foreach ($name in @('ffmpeg', 'ffprobe')) {
        $command = Get-Command $name -ErrorAction SilentlyContinue
        if (-not $command) { return $false }
        $previous = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & $command.Source -version 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) { return $false }
        } catch { return $false } finally { $ErrorActionPreference = $previous }
    }
    return $true
}

function Install-XiaobeiWingetDependency([string]$Id) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return }
    Write-Host "  Installing $Id with winget..."
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & winget install --id $Id --exact --source winget --silent --accept-package-agreements --accept-source-agreements 2>&1 | ForEach-Object { Write-Host "    $_" }
        if ($LASTEXITCODE -ne 0) { Write-Host '  winget did not complete; trying the pinned portable package.' }
    } catch { Write-Host '  winget unavailable; trying the pinned portable package.' }
    finally { $ErrorActionPreference = $previous }
    $paths = @($env:PATH, [Environment]::GetEnvironmentVariable('Path', 'User'),
        [Environment]::GetEnvironmentVariable('Path', 'Machine'))
    if ($env:LOCALAPPDATA) { $paths += (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links') }
    $env:PATH = $paths -join ';'
}

function Install-XiaobeiPortableDependency([string]$Root, [string]$NodeExe, [string]$Name) {
    $pins = [IO.File]::ReadAllText((Join-Path $Root 'scripts\windows-dependencies.lock.json')) | ConvertFrom-Json
    $pin = $pins.$Name
    if (-not $pin) { throw "Unknown Windows dependency: $Name" }
    $cache = if ($env:XIAOBEI_CACHE_DIR) { $env:XIAOBEI_CACHE_DIR } else { Join-Path $env:USERPROFILE '.xiaobei\cache' }
    Write-Host "  Installing portable $Name $($pin.version) from npmmirror..."
    & $NodeExe (Join-Path $Root 'scripts\download-windows-dependency.mjs') $Name $cache
    if ($LASTEXITCODE -ne 0) { throw "$Name download/checksum verification failed" }
    $destination = Join-Path $Root "tools\$Name"
    $staging = "$destination.install-$([Guid]::NewGuid().ToString('N'))"
    New-Item -ItemType Directory -Force -Path $staging | Out-Null
    try {
        $archive = Join-Path $cache $pin.file
        if ($pin.format -eq '7z-sfx') {
            # The official PortableGit SFX handles Windows layout without tar's Unix symlinks.
            # Start-Process joins ArgumentList, so quote the complete output directory explicitly.
            $process = Start-Process -FilePath $archive -ArgumentList @('-y', "-o`"$staging`"") -Wait -PassThru -NoNewWindow
            if ($process.ExitCode -ne 0) { throw "$Name archive extraction failed (exit $($process.ExitCode))" }
        } else {
            & tar -xf $archive -C $staging "--strip-components=$($pin.stripComponents)"
            if ($LASTEXITCODE -ne 0) { throw "$Name archive extraction failed" }
        }
        foreach ($required in $pin.required) {
            if (-not (Test-Path (Join-Path $staging $required) -PathType Leaf)) {
                throw "$Name archive is missing $required"
            }
        }
        if (Test-Path $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
        Move-Item -LiteralPath $staging -Destination $destination
    } finally {
        if (Test-Path $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
    }
    Add-XiaobeiWindowsToolPaths $Root
}

function Ensure-XiaobeiWindowsDependencies([string]$Root, [string]$NodeExe, [switch]$IncludeGit, [switch]$IncludeFonts) {
    if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { throw 'Windows tar is required; enable it before installation' }
    if ($IncludeFonts) {
        foreach ($name in @('msyhl.ttc', 'msyh.ttc', 'msyhbd.ttc')) {
            if (-not (Test-Path (Join-Path $env:WINDIR "Fonts\$name"))) {
                throw "deck-render needs Microsoft YaHei ($name); install the Windows Simplified Chinese font feature"
            }
        }
    }
    Add-XiaobeiWindowsToolPaths $Root
    if ($IncludeGit -and -not (Find-XiaobeiWindowsBash $Root)) {
        Install-XiaobeiWingetDependency 'Git.Git'
        if (-not (Find-XiaobeiWindowsBash $Root)) { Install-XiaobeiPortableDependency $Root $NodeExe 'git' }
        if (-not (Find-XiaobeiWindowsBash $Root)) { throw 'A working Git Bash is required; crew setup cannot continue' }
    }
    if (-not (Test-XiaobeiWindowsFFmpeg)) {
        Install-XiaobeiWingetDependency 'Gyan.FFmpeg'
        if (-not (Test-XiaobeiWindowsFFmpeg)) { Install-XiaobeiPortableDependency $Root $NodeExe 'ffmpeg' }
        if (-not (Test-XiaobeiWindowsFFmpeg)) { throw 'Working FFmpeg and FFprobe are required; installation cannot continue' }
    }
}
