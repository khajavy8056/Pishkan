#!/usr/bin/env python3
"""Run the real shell functions on a pseudo-terminal with fake log readers.
No system journal, sudo, nginx or production files are touched.
"""
import fcntl
import os
import pty
from pathlib import Path
import select
import signal
import subprocess
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[2]

def function(path, start, end):
    text = path.read_text()
    return text[text.index(start):text.index(end, text.index(start))]

def main():
    with tempfile.TemporaryDirectory(prefix='pishkan-live-test-') as tmp:
        tmp = Path(tmp)
        ids = tmp / 'pids'
        for name in ['journalctl', 'tail']:
            tool = tmp / name
            tool.write_text(f'''#!/bin/sh
echo $$ >> {ids}
exec python3 -c 'import time; print("{name.upper()}_READY",flush=True); time.sleep(60)'
''')
            tool.chmod(0o755)
        cli_fn = function(ROOT / 'scripts/pishkan', 'cmd_logs() {', '\ncmd_restart() {')
        panel_fn = function(ROOT / 'scripts/pishkan-panel', 'run_live_logs() {', '\nwatch_deploy_session() {')
        cli = tmp / 'pishkan'
        cli.write_text('#!/bin/bash\nset -Eeuo pipefail\nSERVICE_NAME=pishkan-api\ndie() { echo "$*" >&2; exit 1; }\n' + cli_fn + '\nshift\ncmd_logs "$@"\n')
        cli.chmod(0o755)
        panel = tmp / 'panel'
        panel.write_text('#!/bin/bash\nset -u\nSUDO=""\nC=""\nR=""\nG=""\nY=""\nPISHKAN_BIN=' + str(cli) + '\npause() { read -r -p "Press Enter:" _; }\n' + panel_fn + '\nrun_live_logs\necho PANEL_RETURNED\n')
        panel.chmod(0o755)
        master, slave = pty.openpty()
        def make_session():
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        proc = subprocess.Popen([str(panel)], stdin=slave, stdout=slave, stderr=slave,
                                env={**os.environ, 'PATH': str(tmp) + ':' + os.environ['PATH']}, preexec_fn=make_session)
        os.close(slave)
        output = b''
        def wait_for(needle, timeout=8):
            nonlocal output
            end = time.monotonic() + timeout
            while needle not in output and time.monotonic() < end:
                readable, _, _ = select.select([master], [], [], 0.2)
                if readable:
                    try:
                        output += os.read(master, 4096)
                    except OSError:
                        break
            assert needle in output, output.decode(errors='replace')
        try:
            wait_for(b'JOURNALCTL_READY')
            wait_for(b'TAIL_READY')
            assert proc.poll() is None, 'live mode stopped before Ctrl+C'
            os.write(master, b'\x03')
            wait_for(b'Live logs stopped.')
            wait_for(b'Press Enter:')
            os.write(master, b'\n')
            wait_for(b'PANEL_RETURNED')
            assert proc.wait(timeout=3) == 0
            for pid in ids.read_text().splitlines():
                try:
                    os.kill(int(pid), 0)
                except ProcessLookupError:
                    continue
                raise AssertionError(f'log reader {pid} survived')
            print('PASS: live option keeps following, Ctrl+C returns to panel, readers are cleaned up')
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
            os.close(master)

if __name__ == '__main__':
    main()
