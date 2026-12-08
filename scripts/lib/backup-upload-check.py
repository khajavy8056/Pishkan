#!/usr/bin/env python3
"""Checklist for a live uploads archive; never extracts untrusted paths.

Capture metadata before tar, then compare archive bytes to source files that
still have exactly the same identity/size/timestamps at the end. Concurrently
changed/deleted files are reported as skipped, not called corrupt. This is not
a transactionally consistent DB/files snapshot or a complete restore test.
"""
import errno
import hashlib
import json
import os
import posixpath
import stat
import sys
import tarfile


def fingerprint(st):
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]


def inventory(root):
    result = {}
    def onerror(error):
        raise error
    for base, dirs, names in os.walk(root, topdown=True, onerror=onerror, followlinks=False):
        for name in dirs:
            item = os.path.join(base, name)
            if not stat.S_ISDIR(os.lstat(item).st_mode):
                raise ValueError('unsupported directory entry')
        for name in names:
            item = os.path.join(base, name)
            st = os.lstat(item)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError('unsupported file entry')
            rel = os.path.relpath(item, root).replace(os.sep, '/')
            result[rel] = fingerprint(st)
    return result


class ChangedPath(Exception):
    """An entry disappeared or was replaced while the application was active."""


def open_source(root_fd, name):
    # Resolve every component relative to an already-open directory, never
    # through a symlink. O_NONBLOCK also prevents a replaced FIFO from hanging.
    parts = name.split('/')
    directory = os.dup(root_fd)
    try:
        for component in parts[:-1]:
            next_fd = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = next_fd
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            raise ChangedPath()
        return fd
    except OSError as error:
        if error.errno in (errno.ENOENT, errno.ENOTDIR, errno.ELOOP, errno.ENXIO):
            raise ChangedPath() from error
        raise
    finally:
        os.close(directory)


def source_fingerprint(root_fd, name):
    fd = open_source(root_fd, name)
    try:
        return fingerprint(os.fstat(fd))
    finally:
        os.close(fd)


def sha(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        digest.update(chunk)
    return digest.digest()


def main():
    mode, root, manifest = sys.argv[1:4]
    root = os.path.abspath(root)
    if mode == 'capture':
        data = inventory(root)
        with open(manifest, 'x', encoding='utf-8') as out:
            json.dump(data, out, ensure_ascii=True, separators=(',', ':'))
        os.chmod(manifest, 0o600)
        return
    if mode != 'verify' or len(sys.argv) != 5:
        raise ValueError('invalid mode')
    archive = sys.argv[4]
    with open(manifest, encoding='utf-8') as source:
        before = json.load(source)
    root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    root_identity = (os.fstat(root_fd).st_dev, os.fstat(root_fd).st_ino)
    seen = set()
    compared = 0
    skipped = set()
    with tarfile.open(archive, 'r:gz') as tar:
        for member in tar:
            name = posixpath.normpath(member.name)
            if name in ('.', '') and member.isdir():
                continue
            if name.startswith('/') or name == '..' or name.startswith('../') or not (member.isdir() or member.isfile()):
                raise ValueError('unsafe archive member')
            if member.isdir():
                continue
            if name in seen:
                raise ValueError('duplicate archive member')
            seen.add(name)
            expected = before.get(name)
            if expected is None:
                skipped.add(name)
                continue
            try:
                fd = open_source(root_fd, name)
                with os.fdopen(fd, 'rb') as original:
                    if fingerprint(os.fstat(original.fileno())) != expected:
                        skipped.add(name)
                        continue
                    archived = tar.extractfile(member)
                    if archived is None:
                        raise ValueError('unreadable archive member')
                    with archived:
                        archive_hash = sha(archived)
                    source_hash = sha(original)
                    if fingerprint(os.fstat(original.fileno())) != expected:
                        skipped.add(name)
                        continue
                if source_fingerprint(root_fd, name) != expected:
                    skipped.add(name)
                    continue
            except ChangedPath:
                skipped.add(name)
                continue
            if archive_hash != source_hash:
                raise ValueError('unchanged file differs from archive')
            compared += 1
    for name, expected in before.items():
        if name in seen:
            continue
        try:
            if source_fingerprint(root_fd, name) == expected:
                raise ValueError('unchanged file missing from archive')
        except ChangedPath:
            pass
        skipped.add(name)
    root_now = os.lstat(root)
    if not stat.S_ISDIR(root_now.st_mode) or (root_now.st_dev, root_now.st_ino) != root_identity:
        raise ValueError('upload root changed during verification')
    os.close(root_fd)
    print(json.dumps({'compared': compared, 'changed': len(skipped)}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, EOFError, json.JSONDecodeError) as error:
        print('Upload checklist failed', file=sys.stderr)
        # Only the explicit content/missing-member mismatch is retryable. Do
        # not expose file paths, customer names or subprocess diagnostics.
        sys.exit(2 if str(error) in ('unchanged file differs from archive', 'unchanged file missing from archive') else 1)
