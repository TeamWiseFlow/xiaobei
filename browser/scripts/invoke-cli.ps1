param(
    [AllowEmptyCollection()][AllowEmptyString()][string[]]$CliArguments = @(),
    [AllowEmptyString()][string]$RequestInput = '',
    [switch]$Compatibility
)
$ErrorActionPreference = 'Stop'
$browserRoot = Split-Path $PSScriptRoot -Parent
$installationRoot = Split-Path $browserRoot -Parent
$node = Join-Path $installationRoot 'tools/node/node.exe'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
    $command = Get-Command node -CommandType Application -ErrorAction Stop
    $node = $command.Source
    if ([IO.Path]::GetExtension($node) -in @('.cmd', '.bat')) {
        throw 'The browser PowerShell launcher requires a native Node executable'
    }
}
$adapter = Join-Path $PSScriptRoot 'python-cli.mjs'
$utf8 = New-Object Text.UTF8Encoding($false)
$inputJson = ConvertTo-Json -InputObject @($CliArguments) -Compress -Depth 5
if ($CliArguments -contains '--request-stdin') {
    $inputJson = ConvertTo-Json -InputObject @{ argv = @($CliArguments); stdin = $RequestInput } -Compress -Depth 5
}
$bytes = $utf8.GetBytes($inputJson)
if ($bytes.Length -gt 1MB) { throw 'CLI input exceeds 1 MiB' }

# Only the fixed adapter path and mode enter the native command line.
# Payload values never pass through cmd.exe or native argument serialization.
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $node
$start.Arguments = '"' + $adapter + '"'
if ($Compatibility) { $start.Arguments += ' --compat' }
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = $utf8
$start.StandardErrorEncoding = $utf8
$process = New-Object Diagnostics.Process
$process.StartInfo = $start
$exitCode = 1
try {
    if (-not $process.Start()) { throw 'Could not start the browser CLI' }
    # Drain both streams concurrently; even a large result must not block stderr.
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.BaseStream.Close()
    $process.WaitForExit()
    $outputText = $stdout.GetAwaiter().GetResult()
    $errorText = $stderr.GetAwaiter().GetResult()
    $exitCode = $process.ExitCode
    if ($outputText.Length) {
        # Write Unicode into the PowerShell pipeline, without GBK/936 decoding.
        if ($outputText.EndsWith([string][char]10)) { $outputText = $outputText.Substring(0, $outputText.Length - 1) }
        if ($outputText.EndsWith([string][char]13)) { $outputText = $outputText.Substring(0, $outputText.Length - 1) }
        Write-Output -NoEnumerate $outputText
    }
    if ($errorText.Length) { [Console]::Error.Write($errorText) }
} finally {
    $process.Dispose()
}
exit $exitCode
