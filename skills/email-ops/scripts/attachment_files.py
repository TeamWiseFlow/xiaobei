"""Stream MIME attachment decoding and save complete files without overwriting."""

import base64
import binascii
import hashlib
import mimetypes
import os
from pathlib import Path
import quopri
import re
import tempfile


def decoded_chunks(chunks, encoding):
    encoding = encoding.strip().lower()
    if encoding not in {"base64", "quoted-printable", "7bit", "8bit", "binary"}:
        raise ValueError(f"Unsupported attachment transfer encoding: {encoding}")
    pending = b""
    finished = False
    for chunk in chunks:
        if encoding == "base64":
            chunk = re.sub(rb"[\t\r\n ]+", b"", chunk)
            if finished and chunk:
                raise ValueError("Invalid attachment base64 data after padding")
            pending += chunk
            count = len(pending) // 4 * 4
            if count:
                block, pending = pending[:count], pending[count:]
                try:
                    yield base64.b64decode(block, validate=True)
                except binascii.Error:
                    raise ValueError("Invalid attachment base64 encoding") from None
                finished = b"=" in block
                if finished and pending:
                    raise ValueError("Invalid attachment base64 data after padding")
        elif encoding == "quoted-printable":
            block = pending + chunk
            # Keep a possible =HH escape or =CRLF soft break across fetches.
            end = len(block)
            for length in (2, 1):
                tail = block[-length:]
                if tail == b"=" or (len(tail) == 2 and tail[:1] == b"=" and tail[1:] in b"0123456789abcdefABCDEF\r"):
                    end = len(block) - len(tail)
                    break
            pending = block[end:]
            yield quopri.decodestring(block[:end])
        else:
            yield chunk
    if pending:
        if encoding == "base64":
            try:
                yield base64.b64decode(pending + b"=" * (-len(pending) % 4), validate=True)
            except binascii.Error:
                raise ValueError("Incomplete attachment base64 encoding") from None
        else:
            yield quopri.decodestring(pending)


def safe_filename(filename, part, content_type):
    # Treat both POSIX and Windows separators as untrusted path components.
    name = re.split(r"[/\\]", filename)[-1]
    name = re.sub(r'[<>:"|?*\x00-\x1f\x7f]', "_", name).strip().strip(".")
    if not name:
        name = "attachment-" + part + (mimetypes.guess_extension(content_type) or ".bin")
    if name.split(".", 1)[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}:
        name = "_" + name
    # Leave room for a collision suffix under common 255-byte filesystem limits.
    while len(name.encode("utf-8")) > 200:
        stem, suffix = os.path.splitext(name)
        name = stem[:-1] + suffix if stem and len(suffix.encode("utf-8")) < 80 else name[:-1]
    return name


def save_attachment(chunks, encoding, output_dir, filename, part, content_type, max_bytes=None):
    directory = Path(output_dir).expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=True)
    name = safe_filename(filename, part, content_type)
    temporary = None
    try:
        digest = hashlib.sha256()
        size = 0
        with tempfile.NamedTemporaryFile(prefix=".email-ops-", suffix=".part", dir=directory, delete=False) as stream:
            temporary = Path(stream.name)
            for chunk in decoded_chunks(chunks, encoding):
                size += len(chunk)
                if max_bytes is not None and size > max_bytes:
                    raise ValueError(f"Attachment exceeds --max-bytes ({max_bytes}); no partial file was saved")
                stream.write(chunk)
                digest.update(chunk)
        stem, suffix = os.path.splitext(name)
        index = 1
        while True:
            destination = directory / (name if index == 1 else f"{stem}-{index}{suffix}")
            try:
                # Same-directory hard link publishes the complete file atomically.
                os.link(temporary, destination)
                break
            except FileExistsError:
                index += 1
        return {"part": part, "filename": filename, "saved_filename": destination.name,
                "content_type": content_type, "path": str(destination), "size_bytes": size,
                "sha256": digest.hexdigest()}
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
