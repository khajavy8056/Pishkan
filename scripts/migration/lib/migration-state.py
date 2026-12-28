#!/usr/bin/env python3
"""Pishkan migration — durable operation state.

The workflow can be interrupted at any moment (a runner dies, a human cancels a
job, a deploy window closes). The state of the operation therefore lives in a
JSON document that is committed to a dedicated branch after every phase, never
in the runner's memory. This module is the only writer of that document.

Usage
    migration-state.py init     FILE OPERATION_ID
    migration-state.py set      FILE PATH VALUE      # VALUE parsed as JSON when possible
    migration-state.py get      FILE PATH
    migration-state.py merge    FILE PATH JSON_FILE  # deep-merge an object under PATH
    migration-state.py phase    FILE NAME STATUS [DETAIL]
    migration-state.py status   FILE NAME            # last status of a phase, or empty
    migration-state.py summary  FILE                  # Markdown report on stdout
    migration-state.py validate FILE

Design notes
    * No secret, customer datum or file content is ever written here: callers
      pass counts, sizes, digests, phase names and short remediations only.
    * Every write is atomic (temp file + rename) and re-reads the document, so a
      half-written file can never be published to the state branch.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from datetime import datetime, timezone

SCHEMA_VERSION = 1


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as handle:
            value = json.load(handle)
    except FileNotFoundError:
        return {"schemaVersion": SCHEMA_VERSION, "createdAt": now(), "phases": []}
    except json.JSONDecodeError as error:
        raise SystemExit(f"state file is corrupt: {error}")
    if not isinstance(value, dict):
        raise SystemExit("state file is not an object")
    value.setdefault("schemaVersion", SCHEMA_VERSION)
    value.setdefault("phases", [])
    return value


def save(path: str, document: dict) -> None:
    document["updatedAt"] = now()
    directory = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(directory, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", dir=directory, prefix=".state-", delete=False
    )
    try:
        json.dump(document, handle, ensure_ascii=False, indent=1, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    finally:
        handle.close()
    os.chmod(handle.name, 0o600)
    os.replace(handle.name, path)


def parse_value(raw: str):
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return raw


def walk(document: dict, path: str, create: bool = False) -> tuple:
    """Return (container, key) for a dotted path, creating containers if asked."""
    parts = [part for part in path.split(".") if part]
    if not parts:
        raise SystemExit("empty path")
    container = document
    for part in parts[:-1]:
        if part not in container or not isinstance(container[part], dict):
            if not create:
                raise SystemExit(f"no such path: {path}")
            container[part] = {}
        container = container[part]
    return container, parts[-1]


def deep_merge(target: dict, source: dict) -> dict:
    for key, value in source.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            deep_merge(target[key], value)
        else:
            target[key] = value
    return target


def cmd_init(args: list[str]) -> int:
    path, operation_id = args
    document = load(path)
    document["operationId"] = operation_id
    document.setdefault("createdAt", now())
    document["startedAt"] = now()
    save(path, document)
    print(operation_id)
    return 0


def cmd_set(args: list[str]) -> int:
    path, dotted, raw = args
    document = load(path)
    container, key = walk(document, dotted, create=True)
    container[key] = parse_value(raw)
    save(path, document)
    return 0


def cmd_get(args: list[str]) -> int:
    path, dotted = args
    document = load(path)
    container, key = walk(document, dotted, create=False)
    value = container.get(key, "")
    if isinstance(value, (dict, list)):
        print(json.dumps(value, ensure_ascii=False, sort_keys=True))
    elif isinstance(value, bool):
        # `get` feeds shell comparisons, and Python's "True" is not shell's
        # "true": mismatched case silently turned a healthy source into
        # "no installation found".
        print("true" if value else "false")
    elif value is None:
        print("")
    else:
        print(value)
    return 0


def cmd_merge(args: list[str]) -> int:
    path, dotted, json_file = args
    document = load(path)
    with open(json_file, encoding="utf-8") as handle:
        incoming = json.load(handle)
    if not isinstance(incoming, dict):
        raise SystemExit("merge source must be a JSON object")
    container, key = walk(document, dotted, create=True)
    existing = container.get(key)
    if not isinstance(existing, dict):
        existing = {}
    container[key] = deep_merge(existing, incoming)
    save(path, document)
    return 0


def cmd_phase(args: list[str]) -> int:
    path, name, status = args[:3]
    detail = args[3] if len(args) > 3 else ""
    document = load(path)
    phases = document.setdefault("phases", [])
    entry = {"phase": name, "status": status, "at": now()}
    if detail:
        entry["detail"] = detail[:2000]
    phases.append(entry)
    # The current phase is what a resumed run reads first.
    document["lastPhase"] = name
    document["lastStatus"] = status
    if status in ("ok", "completed"):
        document["lastSuccessPhase"] = name
        document["lastSuccessAt"] = entry["at"]
    save(path, document)
    print(f"{name}: {status}")
    return 0


def cmd_status(args: list[str]) -> int:
    path, name = args
    document = load(path)
    for entry in reversed(document.get("phases", [])):
        if entry.get("phase") == name:
            print(entry.get("status", ""))
            return 0
    print("")
    return 0


def cmd_validate(args: list[str]) -> int:
    path = args[0]
    document = load(path)
    problems = []
    if document.get("schemaVersion") != SCHEMA_VERSION:
        problems.append("unexpected schemaVersion")
    if not document.get("operationId"):
        problems.append("missing operationId")
    for entry in document.get("phases", []):
        if not isinstance(entry, dict) or "phase" not in entry or "status" not in entry:
            problems.append("malformed phase entry")
    if problems:
        print("; ".join(problems), file=sys.stderr)
        return 1
    print("ok")
    return 0


def cmd_summary(args: list[str]) -> int:
    path = args[0]
    document = load(path)
    print(f"# Operation {document.get('operationId', 'unknown')}")
    print()
    print(f"- created: {document.get('createdAt', '?')}")
    print(f"- updated: {document.get('updatedAt', '?')}")
    started = document.get("startedAt", "")
    print(f"- last phase: {document.get('lastPhase', 'none')} ({document.get('lastStatus', 'n/a')})")
    print()
    print("| Phase | Status | At | Detail |")
    print("| --- | --- | --- | --- |")
    for entry in document.get("phases", []):
        detail = str(entry.get("detail", "")).replace("|", "\\|")[:300]
        print(
            "| {phase} | {status} | {at} | {detail} |".format(
                phase=entry.get("phase", "?"),
                status=entry.get("status", "?"),
                at=entry.get("at", ""),
                detail=detail,
            )
        )
    source = document.get("source", {})
    dest = document.get("destination", {})
    for label, facts in (("Source", source), ("Destination", dest)):
        if not facts:
            continue
        print()
        print(f"## {label}")
        for key in (
            "hostname",
            "machineFingerprint",
            "osPretty",
            "installVersion",
            "installCommit",
            "domain",
            "publicIp",
        ):
            if key in facts:
                print(f"- {key}: {facts[key]}")
    backup = document.get("backup", {})
    if backup:
        print()
        print("## Backup")
        for key in (
            "tag",
            "appBundle",
            "appBundleBytes",
            "extraBundleBytes",
            "uploadsFiles",
            "databaseSizeBytes",
            "sourceCommit",
        ):
            if key in backup:
                print(f"- {key}: {backup[key]}")
    verify = document.get("verification", {})
    if verify:
        print()
        print("## Verification")
        for key in ("mismatches", "tablesCompared", "uploadsFiles", "migrationLatest"):
            if key in verify:
                print(f"- {key}: {verify[key]}")
    return 0


def cmd_unset(argv):
    """Remove a top-level section, so a re-run's record cannot be read together
    with a previous run's stale entries."""
    if len(argv) != 2:
        print("usage: migration-state.py unset <file> <section>", file=sys.stderr)
        return 2
    path, section = argv
    data = load(path)
    data.pop(section, None)
    save(path, data)
    return 0


COMMANDS = {
    "init": cmd_init,
    "unset": cmd_unset,
    "set": cmd_set,
    "get": cmd_get,
    "merge": cmd_merge,
    "phase": cmd_phase,
    "status": cmd_status,
    "validate": cmd_validate,
    "summary": cmd_summary,
}


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[0] not in COMMANDS:
        print(__doc__)
        return 2
    handler = COMMANDS[argv[0]]
    try:
        return handler(argv[1:])
    except TypeError:
        print(f"wrong number of arguments for {argv[0]}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
