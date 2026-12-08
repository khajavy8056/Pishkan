#!/usr/bin/env python3
"""Validate or atomically replace only APP_ENCRYPTION_KEY in an env file.

Both the env file and key path are arguments, but the key value is never argv
or output. Does not change DB connection settings. Existing symlinks,
ambiguous entries, or unsafe values are refused.
"""
import os
import re
import stat
import sys
import tempfile


def read_regular(path, limit):
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(path, flags)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            raise ValueError('invalid file')
        with os.fdopen(fd, 'rb', closefd=False) as f:
            data = f.read(limit + 1)
        if len(data) > limit:
            raise ValueError('invalid file')
        return data, st
    finally:
        os.close(fd)


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in ('check', 'apply'):
        raise ValueError('invalid arguments')
    mode, env_file, key_file = sys.argv[1:]
    env, st = read_regular(env_file, 1024 * 1024)
    key, key_st = read_regular(key_file, 1024)
    if key_st.st_mode & 0o077 or not re.fullmatch(rb'[A-Za-z0-9_./+=:-]{32,1024}', key):
        raise ValueError('unsafe key')
    lines = env.splitlines(keepends=True)
    indexes = [i for i, line in enumerate(lines) if re.match(rb'^\s*(?:export\s+)?APP_ENCRYPTION_KEY\s*=', line)]
    if len(indexes) != 1:
        raise ValueError('ambiguous environment')
    if mode == 'check':
        return
    index = indexes[0]
    suffix = b'\r\n' if lines[index].endswith(b'\r\n') else b'\n' if lines[index].endswith(b'\n') else b''
    lines[index] = b'APP_ENCRYPTION_KEY=' + key + suffix
    parent = os.path.dirname(os.path.abspath(env_file))
    fd, temp = tempfile.mkstemp(prefix='.pishkan-env-restore-', dir=parent)
    try:
        os.fchmod(fd, stat.S_IMODE(st.st_mode))
        os.fchown(fd, st.st_uid, st.st_gid)
        with os.fdopen(fd, 'wb') as out:
            fd = -1
            out.write(b''.join(lines))
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, env_file)
        directory = os.open(parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        if fd != -1: os.close(fd)
        if os.path.exists(temp): os.unlink(temp)


try:
    main()
except Exception:
    print('Application encryption key operation failed. Inspect the stopped service and configuration before retrying.', file=sys.stderr)
    sys.exit(1)
