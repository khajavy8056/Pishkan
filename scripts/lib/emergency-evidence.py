#!/usr/bin/env python3
"""Capture configuration and, for SQLite, raw stopped database files.

This is forensic evidence, NOT a database backup or an automatically
restorable archive. Never follow symlinks and never report content or paths.
The calling CLI separately archives uploads, encrypts and verifies the bundle.
"""
import hashlib
import json
import os
import stat
import sys


def copy_stable(source, destination, optional=False):
    # Avoid blocking forever when an unexpected path is a FIFO or device.
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    try:
        fd = os.open(source, flags)
    except FileNotFoundError:
        if optional:
            return {'present': False}
        raise
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode):
            raise ValueError('source is not a regular file')
        out = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        digest = hashlib.sha256()
        try:
            with os.fdopen(out, 'wb') as output:
                out = -1
                while True:
                    chunk = os.read(fd, 1024 * 1024)
                    if not chunk: break
                    digest.update(chunk)
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
        finally:
            if out != -1: os.close(out)
        os.lseek(fd, 0, os.SEEK_SET)
        check = hashlib.sha256()
        while True:
            chunk = os.read(fd, 1024 * 1024)
            if not chunk: break
            check.update(chunk)
        after = os.fstat(fd)
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns) or digest.digest() != check.digest():
            raise ValueError('source changed during capture')
        return {'present': True, 'size': before.st_size, 'sha256': digest.hexdigest()}
    finally:
        os.close(fd)


def main():
    if len(sys.argv) != 5 or sys.argv[3] not in ('sqlite', 'postgres'):
        raise ValueError('invalid arguments')
    out, env, driver, sqlite = sys.argv[1:]
    os.mkdir(out, 0o700)
    records = {'environment': copy_stable(env, os.path.join(out, 'environment.env'))}
    if driver == 'sqlite':
        if not sqlite or not os.path.isabs(sqlite):
            raise ValueError('invalid sqlite path')
        for suffix, name in (('', 'database.sqlite'), ('-wal', 'database.sqlite-wal'), ('-shm', 'database.sqlite-shm')):
            records[name] = copy_stable(sqlite + suffix, os.path.join(out, name), optional=True)
    manifest = {'format': 'pishkan-emergency-evidence-v1', 'driver': driver,
                'databaseBackup': False, 'files': records}
    target = os.path.join(out, 'evidence.json')
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=True, sort_keys=True)
        f.write('\n')
        f.flush()
        os.fsync(f.fileno())


try:
    main()
except Exception:
    print('Emergency evidence capture failed; database and uploads were not replaced.', file=sys.stderr)
    sys.exit(1)
