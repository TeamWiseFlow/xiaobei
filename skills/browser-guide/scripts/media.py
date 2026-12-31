#!/usr/bin/env python3
"""Stage uploads, crop evidence, and export local HTML through shared Chromium."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sys
import tempfile
import uuid


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def stage_upload(args):
    # Use the same state-dir override as the managed browser. An explicit root
    # is required for nonstandard policies; do not guess a /tmp upload root.
    state_dir = Path(os.environ.get("OPENCLAW_STATE_DIR") or Path.home() / ".openclaw")
    root = (Path(args.inbound_root) if args.inbound_root else state_dir / "media/inbound").expanduser()
    root.mkdir(parents=True, exist_ok=True)
    root = root.resolve(strict=True)
    outputs = []
    try:
        for value in args.sources:
            source = Path(value).expanduser()
            if not source.is_absolute():
                raise ValueError("source must be an absolute path")
            source = source.resolve(strict=True)
            if not source.is_file() or source.stat().st_size == 0:
                raise ValueError("source must be a nonempty regular file")
            before = source.stat()
            source_hash = digest(source)
            # Exclusive creation prevents overwriting another task's upload.
            fd, name = tempfile.mkstemp(prefix=f"upload-{uuid.uuid4().hex[:12]}-", suffix=source.suffix, dir=root)
            target = Path(name)
            outputs.append(target)
            with os.fdopen(fd, "wb") as destination, source.open("rb") as original:
                shutil.copyfileobj(original, destination)
            after = source.stat()
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise ValueError("source changed while staging; choose a stable final version")
            if target.stat().st_size != before.st_size or digest(target) != source_hash:
                raise ValueError("staged copy does not match source")
        return {"inboundRoot": str(root), "files": [
            {"source": str(Path(source).expanduser().resolve()), "path": str(target),
             "bytes": target.stat().st_size, "sha256": digest(target)}
            for source, target in zip(args.sources, outputs)
        ]}
    except BaseException:
        for target in outputs:
            target.unlink(missing_ok=True)
        raise


def crop_evidence(args):
    from PIL import Image

    source = Path(args.source).expanduser().resolve(strict=True)
    output = Path(args.output).expanduser().absolute()
    if output.resolve() == source or output.exists():
        raise ValueError("output must be a new file, distinct from the screenshot")
    geometry = json.loads(Path(args.geometry).read_text(encoding="utf-8"))
    # Coordinates are relative to the saved screenshot's origin in CSS pixels.
    # Measure its CSS width/height at capture time; DPR alone is insufficient.
    keys = ("captureWidth", "captureHeight", "x", "y", "width", "height")
    values = {key: float(geometry[key]) for key in keys}
    if not all(math.isfinite(v) for v in values.values()):
        raise ValueError("geometry must be finite")
    cw, ch, x, y, width, height = (values[key] for key in keys)
    if min(cw, ch, width, height) <= 0 or min(x, y) < 0 or x + width > cw or y + height > ch:
        raise ValueError("crop lies outside the captured CSS rectangle")
    with Image.open(source) as screenshot:
        sx, sy = screenshot.width / cw, screenshot.height / ch
        if abs(sx - sy) > max(sx, sy) * 0.01:
            raise ValueError("screenshot and CSS capture dimensions disagree; remeasure")
        box = (math.floor(x * sx), math.floor(y * sy),
               math.ceil((x + width) * sx), math.ceil((y + height) * sy))
        output.parent.mkdir(parents=True, exist_ok=True)
        # PNG preserves the original pixels. Do not resize, repaint or remove UI.
        with output.open("xb") as stream:
            screenshot.crop(box).save(stream, format="PNG")
    return {"source": str(source), "path": str(output), "pixelBox": box,
            "sourceSha256": digest(source), "sha256": digest(output)}


def render_html(args):
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "browser/bridge"))
    from shared_playwright import render_document

    source = Path(args.html).expanduser().resolve(strict=True)
    output = Path(args.output).expanduser().absolute()
    if not source.is_file() or source.suffix.lower() not in {".html", ".htm"}:
        raise ValueError("html must be a local HTML file")
    if output.suffix.lower() not in {".pdf", ".png"}:
        raise ValueError("output must end with .pdf or .png")
    if output.exists() or output.is_symlink():
        raise ValueError("output must be a new file; choose another name")
    if args.selector and output.suffix.lower() == ".pdf":
        raise ValueError("selector applies only to PNG; use print CSS for PDF")
    if not (100 <= args.width <= 4096 and 100 <= args.height <= 4096
            and math.isfinite(args.scale) and 0.1 <= args.scale <= 4):
        raise ValueError("viewport must be 100..4096 and scale must be 0.1..4")
    css_file = Path(args.css_file).expanduser().resolve(strict=True) if args.css_file else None
    output.parent.mkdir(parents=True, exist_ok=True)
    result = render_document(source, output, width=args.width, height=args.height, scale=args.scale,
                             selector=args.selector, css_file=css_file)
    return {**result, "source": str(source), "sha256": digest(output)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    stage = commands.add_parser("stage-upload", help="copy final files into direct inbound children")
    stage.add_argument("sources", nargs="+")
    stage.add_argument("--inbound-root", help="actual inbound root declared by the tool")
    stage.set_defaults(run=stage_upload)
    crop = commands.add_parser("crop-evidence", help="crop a screenshot using measured CSS geometry")
    crop.add_argument("--source", required=True)
    crop.add_argument("--geometry", required=True)
    crop.add_argument("--output", required=True)
    crop.set_defaults(run=crop_evidence)
    render = commands.add_parser("render-html", help="export local HTML using the installed shared Chromium")
    render.add_argument("--html", required=True)
    render.add_argument("--output", required=True, help="new .pdf or .png file")
    render.add_argument("--selector", help="capture one element instead of the full page (PNG only)")
    render.add_argument("--css-file", help="UTF-8 stylesheet, including optional @page/print rules")
    render.add_argument("--width", type=int, default=1280)
    render.add_argument("--height", type=int, default=900)
    render.add_argument("--scale", type=float, default=1)
    render.set_defaults(run=render_html)
    args = parser.parse_args()
    try:
        print(json.dumps(args.run(args), ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, ImportError, RuntimeError) as error:
        parser.exit(1, f"browser-guide: {error}\n")


if __name__ == "__main__":
    main()
