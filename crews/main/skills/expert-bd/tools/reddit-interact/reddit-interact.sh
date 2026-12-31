#!/usr/bin/env bash
set -euo pipefail
SELF="$(readlink -f "${BASH_SOURCE[0]}")"
TOOL_DIR="$(cd "$(dirname "$SELF")" && pwd)"
exec python3 "$TOOL_DIR/../../../_shared/reddit/cli.py" --access interact "$@"
