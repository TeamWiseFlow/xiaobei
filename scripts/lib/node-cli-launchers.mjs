import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Keep launchers independent of the machine and directory used for installation.
export function writeNodeCliLauncher(root, name, entry, { platform = process.platform, browserCompatibility } = {}) {
  const windows = platform === "win32";
  const file = join(root, "bin", windows ? `${name}.cmd` : name);
  const content = windows
    ? [
        "@echo off",
        "setlocal",
        'set "XIAOBEI_CLI_ROOT=%~dp0.."',
        'set "XIAOBEI_CLI_NODE=%XIAOBEI_CLI_ROOT%\\tools\\node\\node.exe"',
        'if not exist "%XIAOBEI_CLI_NODE%" set "XIAOBEI_CLI_NODE=node"',
        `"%XIAOBEI_CLI_NODE%" "%XIAOBEI_CLI_ROOT%\\${entry.replaceAll("/", "\\")}" %*`,
        "exit /b %errorlevel%",
        "",
      ].join("\r\n")
    : `#!/bin/sh
set -eu
XIAOBEI_CLI_SELF=$0
while [ -L "$XIAOBEI_CLI_SELF" ]; do
  XIAOBEI_CLI_DIR=$(CDPATH= cd -P "$(dirname "$XIAOBEI_CLI_SELF")" && pwd)
  XIAOBEI_CLI_SELF=$(readlink "$XIAOBEI_CLI_SELF")
  case "$XIAOBEI_CLI_SELF" in
    /*) ;;
    *) XIAOBEI_CLI_SELF="$XIAOBEI_CLI_DIR/$XIAOBEI_CLI_SELF" ;;
  esac
done
XIAOBEI_CLI_ROOT=$(CDPATH= cd -P "$(dirname "$XIAOBEI_CLI_SELF")/.." && pwd)
if [ -x "$XIAOBEI_CLI_ROOT/tools/node/bin/node" ]; then
  XIAOBEI_CLI_NODE="$XIAOBEI_CLI_ROOT/tools/node/bin/node"
elif [ -x "$XIAOBEI_CLI_ROOT/tools/node/node.exe" ]; then
  XIAOBEI_CLI_NODE="$XIAOBEI_CLI_ROOT/tools/node/node.exe"
else
  XIAOBEI_CLI_NODE=node
fi
exec "$XIAOBEI_CLI_NODE" "$XIAOBEI_CLI_ROOT/${entry}" "$@"
`;

  mkdirSync(join(root, "bin"), { recursive: true });
  // Replace an old npm symlink itself; never overwrite the linked JS entry.
  try {
    unlinkSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  writeFileSync(file, content, { mode: 0o755 });
  if (windows && typeof browserCompatibility === "boolean") {
    const powershell = join(root, "bin", name + ".ps1");
    const script = [
      "$xiaobeiBrowserRoot = Join-Path $PSScriptRoot '..\\browser'",
      "& (Join-Path $xiaobeiBrowserRoot 'scripts\\invoke-cli.ps1') -CliArguments @($args) -RequestInput ([string]::Join([Environment]::NewLine, [string[]]@($input))) -Compatibility:$" + (browserCompatibility ? "true" : "false"),
      "exit $LASTEXITCODE",
      "",
    ].join("\r\n");
    try { unlinkSync(powershell); } catch (error) { if (error.code !== "ENOENT") throw error; }
    writeFileSync(powershell, script, { mode: 0o755 });
  }
  return file;
}
