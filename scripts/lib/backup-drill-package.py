#!/usr/bin/env python3
"""Unpack exactly the known authenticated portable members; never extract paths."""
import gzip
import hashlib
import json
import os
import shutil
import sys
import tarfile


def main():
    archive, destination, driver, db_hash, uploads_hash = sys.argv[1:]
    db = 'database.dump' if driver == 'postgres' else 'database.sqlite' if driver == 'sqlite' else None
    if db is None:
        raise ValueError('invalid_driver')
    expected = {db, 'uploads.tar.gz', 'manifest.json', 'application-key'}
    seen = set()
    with gzip.open(archive, 'rb') as data:
        while data.read(1024 * 1024): pass
    with tarfile.open(archive, 'r:gz') as bundle:
        for member in bundle:
            name = member.name.removeprefix('./')
            if name not in expected or name in seen or not member.isfile():
                raise ValueError('invalid_package_members')
            if name in ('manifest.json', 'application-key') and member.size > 8192:
                raise ValueError('invalid_package_metadata')
            seen.add(name)
            source = bundle.extractfile(member)
            if source is None:
                raise ValueError('invalid_package')
            with source, open(os.path.join(destination, name), 'xb') as target:
                os.fchmod(target.fileno(), 0o600)
                shutil.copyfileobj(source, target, 1024 * 1024)
    if seen != expected:
        raise ValueError('missing_package_members')
    with open(os.path.join(destination, 'manifest.json'), encoding='utf-8') as file:
        manifest = json.load(file)
    if (manifest.get('format') != 'pishkan-backup' or manifest.get('version') != 1 or
            manifest.get('databaseFile') != db or manifest.get('uploadsFile') != 'uploads.tar.gz' or
            manifest.get('databaseChecksum') != db_hash or manifest.get('uploadsChecksum') != uploads_hash):
        raise ValueError('manifest_mismatch')
    for filename, expected_hash in [(db, db_hash), ('uploads.tar.gz', uploads_hash)]:
        digest = hashlib.sha256()
        with open(os.path.join(destination, filename), 'rb') as file:
            for chunk in iter(lambda: file.read(1024 * 1024), b''):
                digest.update(chunk)
        if digest.hexdigest() != expected_hash:
            raise ValueError('checksum_mismatch')
    print('ok')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('package_validation_failed', file=sys.stderr)
        sys.exit(1)
