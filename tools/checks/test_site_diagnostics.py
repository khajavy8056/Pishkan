"""Exercise the diagnostic shell function with fake dependencies, never a VPS."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class SiteDiagnosticsTests(unittest.TestCase):
    def test_read_only_snapshot_and_probe_failures(self):
        source = (ROOT / 'scripts/pishkan').read_text()
        function = source[source.index('cmd_diagnose_site() {'):source.index('\ncmd_restart() {')]
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            calls = tmp / 'calls'
            for tool in ('systemctl', 'nginx', 'curl'):
                path = tmp / tool
                path.write_text(f'''#!/bin/bash
printf '%s %s\\n' '{tool}' "$*" >> "$CALLS"
case '{tool}' in
  systemctl) printf 'ActiveState=active\\nNRestarts=2\\n' ;;
  nginx) exit 0 ;;
  curl) case "$*" in *127.0.0.1:3000*) printf 503 ;; *) printf 000; exit 60 ;; esac ;;
esac
''')
                path.chmod(0o755)
            script = tmp / 'test.sh'
            script.write_text('''#!/bin/bash
set -Eeuo pipefail
SERVICE_NAME=pishkan-api
MAINTENANCE_SNIPPET=/nonexistent
is_installed() { return 1; }
api_port() { echo 3000; }
config_resolve_file() { echo /fake/config; }
config_load() { :; }
config_validate() { :; }
config_get() { echo example.test; }
die() { exit 1; }
''' + function + '\ncmd_diagnose_site\n')
            result = subprocess.run(['bash', str(script)], capture_output=True, text=True, check=True,
                                    env={**os.environ, 'PATH': str(tmp) + ':' + os.environ['PATH'], 'CALLS': str(calls)})
            self.assertIn('api_health_http=503 curl_exit=0', result.stdout)
            self.assertIn('nginx_path=/ http=000 curl_exit=60', result.stdout)
            self.assertIn('nginx_config=ok', result.stdout)
            commands = calls.read_text()
            self.assertIn('--resolve example.test:443:127.0.0.1', commands)
            self.assertNotIn('restart', commands)
            self.assertNotIn('reload', commands)
            self.assertNotIn('/fake/config', result.stdout)


if __name__ == '__main__':
    unittest.main()
