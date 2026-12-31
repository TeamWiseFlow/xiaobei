param(
    [string]$Root = (Split-Path -Parent $PSScriptRoot),
    [switch]$SkipBrowser
)
$ErrorActionPreference = 'Stop'

$tool = Join-Path $Root 'crews\content-producer\skills\expert-video\tools\deck-render'
$node = Join-Path $Root 'tools\node\node.exe'
$npm = Join-Path $Root 'tools\node\npm.cmd'
foreach ($path in @($node, $npm, (Join-Path $tool 'package.json'))) {
    if (-not (Test-Path $path)) { throw "deck-render dependency missing: $path" }
}
# Windows PowerShell's legacy native argument passing removes embedded quotes
# from JavaScript supplied through -p. Read the plain version string instead.
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or "$nodeVersion" -notmatch '^v(\d+)\.') { throw 'Unable to read portable Node.js version' }
if ([int]$Matches[1] -lt 22) { throw "deck-render needs Node >=22 (found $nodeVersion)" }

if ($env:XIAOBEI_GITHUB_PROXY) {
    . (Join-Path $Root 'scripts\lib\download-network.ps1')
    Initialize-XiaobeiDownloadNetwork $Root $node
}

. (Join-Path $Root 'scripts\lib\windows-dependencies.ps1')
Ensure-XiaobeiWindowsDependencies $Root $node -IncludeFonts

$oldPath = $env:PATH
$oldInstallCuda = $env:ONNXRUNTIME_NODE_INSTALL_CUDA
$env:PATH = "$(Split-Path $node);$oldPath"
try {
    $manifest = Get-Content (Join-Path $tool 'package.json') -Raw | ConvertFrom-Json
    $needsNpm = $false
    foreach ($dep in $manifest.dependencies.PSObject.Properties) {
        $installed = Join-Path $tool "node_modules\$($dep.Name)\package.json"
        if (-not (Test-Path $installed)) { $needsNpm = $true; break }
        if ((Get-Content $installed -Raw | ConvertFrom-Json).version -ne $dep.Value) { $needsNpm = $true; break }
    }
    if ($needsNpm) {
        $env:ONNXRUNTIME_NODE_INSTALL_CUDA = 'skip'
        Write-Host 'Installing pinned deck-render npm packages...'
        Push-Location $tool
        try {
            $registry = if ($env:NPM_CONFIG_REGISTRY) { $env:NPM_CONFIG_REGISTRY } else { 'https://registry.npmmirror.com' }
            & $npm install --omit=dev --no-audit --no-fund "--registry=$registry"
            if ($LASTEXITCODE -ne 0) { throw 'deck-render npm install failed' }
        } finally { Pop-Location }
    }
    $sharedArgs = @((Join-Path $Root 'scripts\install-playwright.mjs'), '--root', $Root)
    if ($SkipBrowser) { $sharedArgs += '--skip-browser' }
    & $node @sharedArgs
    if ($LASTEXITCODE -ne 0) { throw 'Shared Playwright/Chromium installation failed' }
    Write-Host 'deck-render ready: HyperFrames 0.8.50, shared Playwright/Chromium, Microsoft YaHei'
} finally {
    $env:PATH = $oldPath
    $env:ONNXRUNTIME_NODE_INSTALL_CUDA = $oldInstallCuda
}
