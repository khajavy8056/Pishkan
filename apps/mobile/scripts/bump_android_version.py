#!/usr/bin/env python3
"""Bump Flutter's Android release version for a server APK publication.

The latest published Android release tag is used as a lower bound, so a
re-run cannot accidentally publish the same version when pubspec.yaml lags.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

VERSION_RE = re.compile(r"(?m)^version:[ \t]*([0-9]+)\.([0-9]+)\.([0-9]+)\+([0-9]+)[ \t]*$")
RELEASE_RE = re.compile(r"^android-v([0-9]+)\.([0-9]+)\.([0-9]+)$")


def bump(text: str, latest_release_tag: str = "") -> tuple[str, str, str]:
    matches = list(VERSION_RE.finditer(text))
    if len(matches) != 1:
        raise ValueError("Expected exactly one pubspec version in x.y.z+BUILD format.")

    match = matches[0]
    current = tuple(int(match.group(i)) for i in range(1, 4))
    current_build = int(match.group(4))
    latest = RELEASE_RE.fullmatch(latest_release_tag.strip())
    latest_version = tuple(int(latest.group(i)) for i in range(1, 4)) if latest else (0, 0, 0)

    major, minor, patch = max(current, latest_version)
    # This project keeps the Android versionCode in step with the numeric
    # release sequence. Consider both values so a stale tag/pubspec cannot
    # produce an APK that Android treats as the same or an older installation.
    build_code = max(current_build, current[2], latest_version[2]) + 1
    old_version = match.group(0).split(":", 1)[1].strip()
    new_version = f"{major}.{minor}.{patch + 1}+{build_code}"
    new_text = text[: match.start()] + f"version: {new_version}" + text[match.end() :]
    return new_text, old_version, new_version


def main() -> int:
    if len(sys.argv) != 2:
        print(f"Usage: {Path(sys.argv[0]).name} <pubspec.yaml>", file=sys.stderr)
        return 2

    path = Path(sys.argv[1])
    original = path.read_text(encoding="utf-8")
    try:
        updated, old_version, new_version = bump(
            original, os.environ.get("ANDROID_LATEST_RELEASE_TAG", "")
        )
    except ValueError as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1

    path.write_text(updated, encoding="utf-8")
    print(f"::notice::Android release version: {old_version} -> {new_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
