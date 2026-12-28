#!/usr/bin/env bash
# email-ops.sh — email-ops 顶层 wrapper（薄转发）
# 让 agent 用 `email-ops <cmd>` 走 PATH，零路径拼接。
# list/read/download 转发到 IMAP 脚本；原有发信参数继续转发到 SMTP 脚本。
set -euo pipefail
SELF="${BASH_SOURCE[0]}"
# Resolve symlink (wrapper is ln -sfn'd into ~/.openclaw/bin) so SCRIPT_DIR points at the real skill dir.
while [ -L "$SELF" ]; do SELF="$(readlink -f "$SELF")"; done
SCRIPT_DIR="$(cd "$(dirname "$SELF")" && pwd)"
case "${1:-}" in
  list|read|download)
    exec python3 "$SCRIPT_DIR/scripts/read_email.py" "$@"
    ;;
  --help|-h)
    printf '%s\n' 'Read mail: email-ops list [--unread] [--limit 20] [--mailbox INBOX]' \
      '           email-ops read --uid UID [--uidvalidity VALUE] [--mailbox INBOX]' \
      '           email-ops download --uid UID --uidvalidity VALUE --output-dir DIR [--part PART] [--mailbox INBOX]' \
      'Use email-ops list --help, email-ops read --help or email-ops download --help for IMAP options.' ''
    ;;
esac
exec python3 "$SCRIPT_DIR/scripts/send_email.py" "$@"
