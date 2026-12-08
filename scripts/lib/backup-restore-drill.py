#!/usr/bin/env python3
"""Disposable SQLite/PostgreSQL and uploads restore drill.

This helper deliberately cannot connect to a live database or select a restore
location. It creates and removes its own private working directory, never
changes either input, and never invokes the application's production restore.
PostgreSQL runs in a private, disposable cluster; remote download and
encrypted package handling are provided by the API orchestration.
"""
import argparse
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import posixpath
import signal
import sqlite3
import stat
import sys
import tarfile
import tempfile
import zlib


class DrillError(Exception):
    pass


def fingerprint(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def open_input(filename):
    before = os.lstat(filename)
    if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode):
        raise DrillError('invalid_input')
    fd = os.open(filename, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    opened = os.fstat(fd)
    if not stat.S_ISREG(opened.st_mode) or fingerprint(before) != fingerprint(opened):
        os.close(fd)
        raise DrillError('input_changed')
    return os.fdopen(fd, 'rb'), fingerprint(opened)


def sha_file(file):
    digest = hashlib.sha256()
    with open(file, 'rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def verify_input_hash(file, expected):
    if len(expected) != 64 or any(c not in '0123456789abcdef' for c in expected):
        raise DrillError('invalid_checksum')
    digest = hashlib.sha256()
    with open_input(file)[0] as stream:
        before = fingerprint(os.fstat(stream.fileno()))
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
        if fingerprint(os.fstat(stream.fileno())) != before:
            raise DrillError('input_changed')
    if digest.hexdigest() != expected:
        raise DrillError('checksum_mismatch')


def copy_database(source, target, expected):
    with open_input(source)[0] as stream:
        before = fingerprint(os.fstat(stream.fileno()))
        sha = hashlib.sha256()
        with open(target, 'xb') as result:
            os.fchmod(result.fileno(), 0o600)
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                sha.update(block)
                result.write(block)
            result.flush()
        if fingerprint(os.fstat(stream.fileno())) != before:
            raise DrillError('input_changed')
    if sha.hexdigest() != expected or sha_file(target) != expected:
        raise DrillError('database_copy_mismatch')


def verify_sqlite(database):
    # Explicit readonly URI: all checks apply only to the copied file, never to
    # the live SQLite path or its WAL. No schema from the dump is executed.
    uri = Path(database).resolve().as_uri() + '?mode=ro'
    with sqlite3.connect(uri, uri=True) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA query_only=ON')
        result = db.execute('PRAGMA integrity_check').fetchall()
        if result != [('ok',)]:
            raise DrillError('sqlite_integrity')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {'users', 'schema_migrations'}.issubset(tables):
            raise DrillError('sqlite_schema')
        if db.execute('SELECT COUNT(*) FROM schema_migrations').fetchone()[0] < 1:
            raise DrillError('sqlite_schema')
        users = db.execute('SELECT COUNT(*) FROM users').fetchone()[0]
        return int(users)


def restore_uploads(archive, destination, expected):
    os.mkdir(destination, 0o700)
    seen = set()
    hashes = []
    file_count = 0
    total_bytes = 0
    with open_input(archive)[0] as stream:
        before = fingerprint(os.fstat(stream.fileno()))
        source_digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            source_digest.update(block)
        if source_digest.hexdigest() != expected or fingerprint(os.fstat(stream.fileno())) != before:
            raise DrillError('checksum_mismatch')
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r:gz') as bundle:
            for member in bundle:
                name = posixpath.normpath(member.name)
                if name in ('', '.') and member.isdir():
                    continue
                if (name in ('', '.', '..') or name.startswith('/') or name.startswith('../') or
                        not (member.isdir() or member.isfile()) or name in seen):
                    raise DrillError('unsafe_archive')
                seen.add(name)
                target = os.path.join(destination, *name.split('/'))
                if os.path.commonpath((destination, target)) != destination:
                    raise DrillError('unsafe_archive')
                if member.isdir():
                    os.makedirs(target, mode=0o700, exist_ok=True)
                    if not os.path.isdir(target):
                        raise DrillError('unsafe_archive')
                    continue
                os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
                source = bundle.extractfile(member)
                if source is None:
                    raise DrillError('unreadable_archive')
                digest = hashlib.sha256()
                with source, open(target, 'xb') as output:
                    os.fchmod(output.fileno(), 0o600)
                    for block in iter(lambda: source.read(1024 * 1024), b''):
                        digest.update(block)
                        output.write(block)
                hashes.append((target, digest.hexdigest()))
                file_count += 1
                total_bytes += member.size
        # Tar readers can stop at end-of-archive before the gzip trailer. Read
        # the entire stream too, so truncated or damaged CRC cannot pass.
        stream.seek(0)
        with gzip.GzipFile(fileobj=stream, mode='rb') as zipped:
            for _ in iter(lambda: zipped.read(1024 * 1024), b''):
                pass
        if fingerprint(os.fstat(stream.fileno())) != before:
            raise DrillError('input_changed')
    for target, expected in hashes:
        if sha_file(target) != expected:
            raise DrillError('uploads_copy_mismatch')
    return file_count, total_bytes


def run(database, uploads, scratch_root, database_hash, uploads_hash, driver='sqlite'):
    # The only directory we ever delete is the one created by mkdtemp below.
    root = os.path.realpath(scratch_root)
    if not os.path.isdir(root):
        raise DrillError('scratch_unavailable')
    verify_input_hash(database, database_hash)
    verify_input_hash(uploads, uploads_hash)
    with tempfile.TemporaryDirectory(prefix='.pishkan-restore-drill-', dir=root) as work:
        os.chmod(work, 0o700)
        restored_db = os.path.join(work, 'database.backup')
        copy_database(database, restored_db, database_hash)
        if driver == 'sqlite':
            users = verify_sqlite(restored_db)
        elif driver == 'postgres':
            helper = os.path.join(os.path.dirname(__file__), 'backup-drill-postgres.py')
            spec = importlib.util.spec_from_file_location('drill_postgres', helper)
            if spec is None or spec.loader is None:
                raise DrillError('postgres_server_tools_missing')
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            try:
                users = module.restore(restored_db, root)
            except module.Failure as error:
                raise DrillError(str(error)) from error
        else:
            raise DrillError('invalid_driver')
        count, size = restore_uploads(uploads, os.path.join(work, 'uploads'), uploads_hash)
        # Check again after extraction/copy to catch source replacement or
        # mutation between the initial check and the actual restore attempt.
        verify_input_hash(database, database_hash)
        verify_input_hash(uploads, uploads_hash)
        # A successful exit includes successful cleanup of this private copy.
        result = {'ok': True, 'driver': driver, 'users': users, 'files': count, 'fileBytes': size}
    return result


def main():
    parser = argparse.ArgumentParser(description='Restore-test a database and uploads in a new disposable private directory.')
    parser.add_argument('--driver', choices=('sqlite', 'postgres'), default='sqlite')
    parser.add_argument('--database', required=True, help='backup file, never a live database')
    parser.add_argument('--uploads', required=True, help='uploads tar.gz backup')
    parser.add_argument('--scratch-root', required=True, help='private temporary storage with enough space')
    parser.add_argument('--database-sha256', required=True, help='recorded checksum for the database backup')
    parser.add_argument('--uploads-sha256', required=True, help='recorded checksum for the uploads backup')
    args = parser.parse_args()
    def interrupted(_signal, _frame):
        raise DrillError('interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        print(json.dumps(run(args.database, args.uploads, args.scratch_root, args.database_sha256, args.uploads_sha256, args.driver)))
    except (DrillError, OSError, sqlite3.Error, tarfile.TarError, EOFError, ValueError, zlib.error) as error:
        # Return an actionable category, not customer filenames or secrets.
        code = str(error) if isinstance(error, DrillError) else 'io_or_format_error'
        print(json.dumps({'ok': False, 'error': code}), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
