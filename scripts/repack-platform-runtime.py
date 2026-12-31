#!/usr/bin/env python3
"""Repack a pinned runtime with reviewed business files and a maintenance version.

Run with the managed Python interpreter. No upstream code is downloaded.
"""

import argparse
import base64
import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--help-file", type=Path)
    parser.add_argument("--overlay", type=Path, help="Reviewed dist/ files; dependencies and protocol assets stay pinned")
    parser.add_argument("--version", required=True)
    parser.add_argument("--release-tag", required=True)
    args = parser.parse_args()
    if not args.help_file and not args.overlay:
        parser.error("Provide --help-file or --overlay")
    if not re.fullmatch(r"\d+\.\d+\.\d+", args.version):
        parser.error("--version must be a numeric maintenance version")
    if not re.fullmatch(r"v\d+\.\d+\.\d+", args.release_tag):
        parser.error("--release-tag must be a product version tag")

    root = Path(__file__).resolve().parents[1]
    skill = root / "crews/main/skills/platform-runtime"
    profile_path = skill / "runtime-profile.json"
    package_path = skill / "package.json"
    profile = json.loads(profile_path.read_text())
    manifest = json.loads(package_path.read_text())
    source = args.source.read_bytes()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(source).digest()).decode()
    if integrity != profile["integrity"]:
        raise ValueError("Source archive does not match the current profile")
    current = tuple(map(int, profile["version"].split(".")))
    if tuple(map(int, args.version.split("."))) != (*current[:2], current[2] + 1):
        raise ValueError("Only the next maintenance version is allowed")

    with tarfile.open(fileobj=io.BytesIO(source), mode="r:gz") as archive:
        members = archive.getmembers()
        if any(not member.isfile() for member in members):
            raise ValueError("Expected a regular-file-only prepared archive")
        files = {member.name: archive.extractfile(member).read() for member in members}
    if len(files) != len(members):
        raise ValueError("Duplicate archive member")
    package = json.loads(files["package/package.json"])
    if (package["name"], package["version"], package["dependencies"]) != (
        profile["package"], profile["version"], profile["dependencies"]
    ):
        raise ValueError("Source package metadata changed")
    pinned = {"dist/platforms/index.js": profile["registrySha256"], **profile["businessAssets"]}
    for name, digest in pinned.items():
        if hashlib.sha256(files["package/" + name]).hexdigest() != digest:
            raise ValueError("Pinned runtime file changed: " + name)

    package["version"] = args.version
    replacements = {
        "package/package.json": (json.dumps(package, ensure_ascii=False, indent=2) + "\n").encode(),
    }
    if args.help_file:
        replacements["package/dist/cli/help.js"] = args.help_file.read_bytes()
    if args.overlay:
        for path in sorted(args.overlay.rglob("*")):
            if path.is_symlink():
                raise ValueError("Overlay links are not supported")
            if not path.is_file():
                continue
            name = path.relative_to(args.overlay).as_posix()
            if not name.startswith("dist/") or not name.endswith(".js") or name == "dist/platforms/index.js":
                raise ValueError("Overlay must contain reviewed business JavaScript only")
            replacements["package/" + name] = path.read_bytes()
    if any(not data for data in replacements.values()):
        raise ValueError("Replacement must not be empty")
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", filename="", mtime=0, compresslevel=9) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for member in members:
                data = replacements.get(member.name, files[member.name])
                info = copy.copy(member)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
            for name in sorted(replacements.keys() - files.keys()):
                data = replacements[name]
                info = tarfile.TarInfo(name)
                info.mode = 0o644
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
    artifact = output.getvalue()
    filename = f"xiaobei-platform-backend-{args.version}.tgz"
    target = skill / "assets" / filename
    if target.exists():
        raise FileExistsError(target)
    # All other members, including licenses and protocol assets, stay unchanged.
    with tarfile.open(fileobj=io.BytesIO(artifact), mode="r:gz") as archive:
        actual = {member.name: archive.extractfile(member).read() for member in archive.getmembers()}
    if actual != {**files, **replacements}:
        raise ValueError("Repacked archive failed member verification")

    old_filename = profile["artifact"]["filename"]
    profile["version"] = args.version
    profile["integrity"] = "sha512-" + base64.b64encode(hashlib.sha512(artifact).digest()).decode()
    profile["artifact"] = {
        "filename": filename,
        "url": f"https://github.com/TeamWiseFlow/xiaobei/releases/download/{args.release_tag}/{filename}",
    }
    manifest["xiaobei"]["dependencyInstaller"]["inputs"] = [
        f"assets/{filename}" if entry == f"assets/{old_filename}" else entry
        for entry in manifest["xiaobei"]["dependencyInstaller"]["inputs"]
    ]
    target.write_bytes(artifact)
    target.with_suffix(".tgz.sha256").write_text(hashlib.sha256(artifact).hexdigest() + "  " + filename + "\n")
    profile_path.write_text(json.dumps(profile, ensure_ascii=False, indent=2) + "\n")
    package_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"artifact": str(target), "sha256": hashlib.sha256(artifact).hexdigest(), "changed_members": sorted(replacements)}))


if __name__ == "__main__":
    main()
