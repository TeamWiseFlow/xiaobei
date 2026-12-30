"""Permission checks for local files containing browser lease tokens."""
from __future__ import annotations

import os
from pathlib import Path
import stat
import subprocess

IS_WINDOWS = os.name == "nt"


def validate_private_file(path: Path) -> None:
    """Reject links and shared files; use Windows ACLs instead of POSIX mode bits."""
    for target, directory in ((path.parent, True), (path, False)):
        info = target.lstat()
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))):
            raise ValueError("Login state must be a regular file in a real directory")
        if not IS_WINDOWS and (info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise ValueError("Login state must be private to its owner")
    if IS_WINDOWS:
        # A Windows st_mode of 0666 says nothing about access to the lease token.
        # Inspect both the file and its parent; do not weaken existing ACLs.
        windows = Path(os.environ.get("SystemRoot", r"C:\Windows"))
        powershell = windows / "System32/WindowsPowerShell/v1.0/powershell.exe"
        script = Path(__file__).resolve().parents[1] / "scripts/check-private-state.ps1"
        result = subprocess.run(
            [str(powershell), "-NoLogo", "-NoProfile", "-NonInteractive",
             "-ExecutionPolicy", "Bypass", "-File", str(script), "-Path", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=15, shell=False,
        )
        if result.returncode:
            raise ValueError("Login state ACL grants access outside the current user, SYSTEM and Administrators")
