#!/usr/bin/env python3
"""Restore a custom dump into a disposable PostgreSQL *cluster*, not live DB.

The cluster has no TCP listener and lives under the service user's private
storage. The dump is restored by a non-superuser without production credentials.
A PostgreSQL server/toolchain compatible with the dump must be installed.
"""
import glob
import os
from pathlib import Path
import secrets
import signal
import shlex
import shutil
import subprocess
import sys
import tempfile


class Failure(Exception):
    pass


def toolchain():
    # The installed server binaries are commonly versioned and absent from PATH.
    configured = os.environ.get('PISHKAN_DRILL_PG_BIN')
    if configured:
        if not os.path.isabs(configured) or not all(os.access(os.path.join(configured, tool), os.X_OK) for tool in ('initdb', 'pg_ctl', 'psql', 'pg_restore')):
            raise Failure('postgres_server_tools_missing')
        return configured
    candidates = []
    if shutil.which('pg_config'):
        try:
            candidates.append(subprocess.check_output(['pg_config', '--bindir'], text=True, timeout=5).strip())
        except (OSError, subprocess.SubprocessError):
            pass
    candidates += sorted(glob.glob('/usr/lib/postgresql/*/bin'), reverse=True)
    candidates += [str(Path(shutil.which('initdb')).parent)] if shutil.which('initdb') else []
    for candidate in candidates:
        if all(os.access(os.path.join(candidate, tool), os.X_OK) for tool in ('initdb', 'pg_ctl', 'psql', 'pg_restore')):
            return candidate
    raise Failure('postgres_server_tools_missing')


def command(args, env, timeout=900):
    result = subprocess.run(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, timeout=timeout)
    if result.returncode:
        raise Failure('postgres_stage_failed')
    return result.stdout


def restore(dump, scratch):
    if os.geteuid() == 0:
        raise Failure('postgres_must_run_unprivileged')
    bindir = toolchain()
    get = lambda tool: os.path.join(bindir, tool)
    # Exclude all PG* variables (including production connection and service
    # files) and home settings; every client argument is explicitly provided.
    clean = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    clean.update({'PGCONNECT_TIMEOUT': '10', 'LC_ALL': 'C', 'PGAPPNAME': 'pishkan-restore-drill'})
    work = tempfile.mkdtemp(prefix='.pishkan-pg-drill-', dir=scratch)
    socketdir = tempfile.mkdtemp(prefix='pishkan-pg-', dir='/tmp')
    os.chmod(work, 0o700)
    os.chmod(socketdir, 0o700)
    data = os.path.join(work, 'data')
    port = str(10000 + secrets.randbelow(50000))
    start_attempted = False
    start_confirmed = False
    cleanup_ok = True
    try:
        command([get('initdb'), '-D', data, '-U', 'drill_admin', '--encoding=UTF8', '--auth-local=trust', '--auth-host=reject', '--no-instructions'], clean, 120)
        options = f"-c listen_addresses='' -c unix_socket_directories={shlex.quote(socketdir)} -c port={port} -c max_connections=10"
        start_attempted = True
        command([get('pg_ctl'), '-D', data, '-l', os.path.join(work, 'postgres.log'), '-o', options, '-w', '-t', '60', 'start'], clean, 90)
        start_confirmed = True
        conn = ['-h', socketdir, '-p', port, '-U', 'drill_admin', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1']
        command([get('psql'), *conn, '-c', 'CREATE ROLE drill_user LOGIN'], clean, 30)
        command([get('psql'), *conn, '-c', 'CREATE DATABASE drill OWNER drill_user TEMPLATE template0'], clean, 30)
        command([get('pg_restore'), '-h', socketdir, '-p', port, '-U', 'drill_user', '-d', 'drill', '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges', dump], clean)
        sql = "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM schema_migrations)"
        output = command([get('psql'), '-h', socketdir, '-p', port, '-U', 'drill_user', '-d', 'drill', '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-c', sql], clean, 30).strip()
        parts = output.split('|')
        if len(parts) != 2 or not all(p.isdigit() for p in parts) or int(parts[1]) < 1:
            raise Failure('postgres_schema_invalid')
        return int(parts[0])
    finally:
        if start_attempted:
            try:
                status = subprocess.run([get('pg_ctl'), '-D', data, 'status'], env=clean, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10).returncode
                if status == 0:
                    command([get('pg_ctl'), '-D', data, '-m', 'immediate', '-w', '-t', '60', 'stop'], clean, 75)
                elif status != 3 or not start_confirmed:
                    # A timed-out start can still be launching even without a
                    # visible PID yet. Preserve its files for manual review.
                    cleanup_ok = False
            except (Failure, OSError, subprocess.SubprocessError):
                cleanup_ok = False
        if cleanup_ok:
            shutil.rmtree(work)
            shutil.rmtree(socketdir)
        else:
            # Never erase the files of a potentially running postgres process.
            raise Failure('postgres_cleanup_failed')


if __name__ == '__main__':
    def interrupted(_signal, _frame):
        raise Failure('postgres_interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        if len(sys.argv) != 3:
            raise Failure('invalid_arguments')
        print(restore(sys.argv[1], sys.argv[2]))
    except (Failure, OSError, subprocess.SubprocessError) as exc:
        print(str(exc) if isinstance(exc, Failure) else 'postgres_stage_failed', file=sys.stderr)
        sys.exit(1)
