#!/usr/bin/env python3
"""Remove stale JAR/v1 signing metadata from an APK before re-signing it."""
from __future__ import annotations

import sys
import zipfile
from pathlib import Path


_SIGNATURE_SUFFIXES = (".SF", ".RSA", ".DSA", ".EC", ".SIG")


def is_jar_signature_entry(name: str) -> bool:
    """Return whether a ZIP entry is JAR signature metadata at META-INF root."""
    parts = name.replace("\\", "/").split("/")
    if len(parts) != 2 or parts[0].upper() != "META-INF":
        return False

    leaf = parts[1].upper()
    return (
        leaf == "MANIFEST.MF"
        or leaf.startswith("SIG-")
        or leaf.endswith(_SIGNATURE_SUFFIXES)
    )


def strip_signatures(source_path: Path, output_path: Path) -> int:
    """Copy an APK ZIP while removing only root-level JAR signature entries."""
    if source_path.resolve() == output_path.resolve():
        raise ValueError("source APK and output APK must be different files")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    removed = 0
    with zipfile.ZipFile(source_path, "r") as source:
        with zipfile.ZipFile(output_path, "w", allowZip64=True) as output:
            output.comment = source.comment
            for entry in source.infolist():
                if not entry.is_dir() and is_jar_signature_entry(entry.filename):
                    removed += 1
                    continue
                output.writestr(entry, source.read(entry))
    return removed


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(f"Usage: {Path(argv[0]).name} <source.apk> <output.apk>", file=sys.stderr)
        return 2

    source_path = Path(argv[1])
    output_path = Path(argv[2])
    try:
        removed = strip_signatures(source_path, output_path)
    except (OSError, ValueError, zipfile.BadZipFile, RuntimeError) as error:
        print(f"Could not prepare APK for v1 signing: {error}", file=sys.stderr)
        return 1

    print(f"Removed {removed} stale JAR-signature entr{'y' if removed == 1 else 'ies'}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
