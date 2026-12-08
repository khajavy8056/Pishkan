#!/usr/bin/env python3
"""Exercise real provision/render functions with an old current and new release.

Only nginx, systemctl and filesystem roots are mocked; the scripts' actual source
selection, provision flow, template renderer, install and restore logic execute.
Never touches /etc, the host nginx, services, or application data.
"""
from pathlib import Path
import os
import re
import shutil
import socket
import ssl
import time
import urllib.error
import urllib.request
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = (ROOT / 'scripts/pishkan').read_text()


def function(name):
    match = re.search(r'^' + re.escape(name) + r'\(\) \{\n.*?^\}', SCRIPT, re.M | re.S)
    if not match:
        raise AssertionError(f'missing function: {name}')
    return match.group(0)


class ProvisionReleaseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.old = self.root / 'old'
        self.new = self.root / 'new'
        for release in [self.old, self.new]:
            shutil.copytree(ROOT / 'deploy/nginx', release / 'deploy/nginx')
            for template in (release / 'deploy/nginx').glob('*.conf'):
                template.write_text(template.read_text().replace('/etc/nginx/snippets', str(self.root / 'nginx/snippets'))
                                    .replace('/var/log/nginx', str(self.root / 'nginx/logs')))
            (release / 'scripts/lib').mkdir(parents=True)
            (release / 'scripts/lib/common.sh').write_text('# present\n')
        # Reproduce an older installed release lacking the new snippet.
        (self.old / 'deploy/nginx/snippets/pishkan-static-security.conf').unlink()
        self.current = self.root / 'current'
        self.current.symlink_to(self.old, target_is_directory=True)
        self.nginx = self.root / 'nginx'
        for sub in ['sites-available', 'sites-enabled', 'snippets', 'logs']:
            (self.nginx / sub).mkdir(parents=True)
        (self.nginx / 'sites-available/old.conf').write_text('server { listen 127.0.0.1:18181; }\n')
        (self.nginx / 'sites-enabled/old.conf').symlink_to(self.nginx / 'sites-available/old.conf')
        (self.nginx / 'snippets/pishkan-proxy.conf').write_text('# old proxy\n')
        (self.root / 'nginx-home/logs').mkdir(parents=True)
        (self.root / 'nginx-main.conf').write_text(
            f'error_log stderr; pid {self.root}/nginx-home/logs/nginx.pid; '
            f'events {{}} http {{ include {self.nginx}/sites-enabled/*.conf; }}\n')
        self.config = self.root / 'config'
        self.config.mkdir()
        (self.config / 'deploy.conf').touch()
        self.state = self.root / 'state'
        self.state.mkdir()

    def run_flow(self, script_dir, mode='provision', reject_nginx=False, backup=''):
        sections = '\n\n'.join(function(n) for n in [
            'nginx_restore_backup', 'provision_source_dir', 'apply_nginx_config', 'cmd_provision',
        ])
        # Redirect hard-coded production paths into an isolated fixture.
        sections = sections.replace('/etc/nginx', str(self.nginx))
        sections = sections.replace('/var/www/letsencrypt', str(self.root / 'acme'))
        sections = sections.replace('/tmp/pishkan-nginx-t.log', str(self.root / 'nginx-test.log'))
        # The host test user cannot chown to root; ownership isn't under test.
        sections = sections.replace('install -d -o root -g root -m 0755', 'install -d -m 0755')
        setup = r'''
set -euo pipefail
. "$REPO/scripts/lib/config.sh"
heading() { :; }; log() { :; }; ok() { :; }; warn() { :; }; err() { echo "$*" >&2; }
die() { echo "$*" >&2; exit 1; }
require_root() { :; }; is_installed() { return 0; }
config_resolve_file() { echo "$CONFIG_DIR/deploy.conf"; }
config_load() { :; }; config_validate() { :; }; config_report() { :; }
config_get() { case "$1" in TLS_MODE) echo off;; *) echo '';; esac; }
config_blog_subdomain() { :; }; config_cors_origins() { echo http://site.test; }
config_app_url() { echo http://site.test; }; config_tls_hosts() { :; }
config_main_hosts() { echo site.test; }; api_port() { echo 3000; }
nginx_fragment_listen_http() { printf "    listen 127.0.0.1:18180;\n"; }
read_env_value() { case "$1" in APP_URL|API_URL|CORS_ORIGINS) echo http://site.test;; COOKIE_SECURE) echo false;; BACKUP_DIR) printf '%s' "$TEST_BACKUP_VALUE";; esac; }
set_env_value() { printf '%s=%s\n' "$1" "$2" >> "$TEST_ROOT/environment-updates"; }
ensure_api_backup_dir() { echo "$*" >> "$TEST_ROOT/backup-created"; }
wait_for_health() { :; }
maintenance_reconcile_auto_off() { :; }
nginx() {
  test "$1" = '-t'
  if [ "${SIMULATE_NGINX_REJECTION:-0}" = 1 ]; then echo 'synthetic invalid config' >&2; return 1; fi
  test -f "$TEST_NGINX/snippets/pishkan-static-security.conf"
  grep -q pishkan-static-security "$TEST_NGINX/sites-available/pishkan.conf"
  grep -q "root $CURRENT_LINK/apps/web/dist;" "$TEST_NGINX/sites-available/pishkan.conf"
  ! grep -q '__[A-Z_]*__' "$TEST_NGINX/sites-available/pishkan.conf"
  if [ -n "${PISHKAN_TEST_NGINX:-}" ]; then
    "$PISHKAN_TEST_NGINX" -t -p "$TEST_ROOT/nginx-home" -c "$TEST_ROOT/nginx-main.conf"
  fi
}
systemctl() { echo "$*" >> "$TEST_ROOT/systemctl.log"; }
'''
        env = dict(os.environ, REPO=str(ROOT), TEST_ROOT=str(self.root), TEST_NGINX=str(self.nginx),
                   SCRIPT_DIR=str(script_dir), CURRENT_LINK=str(self.current), CONFIG_DIR=str(self.config),
                   STATE_DIR=str(self.state), APP_ROOT=str(self.root), APP_NAME='pishkan',
                   SIMULATE_NGINX_REJECTION='1' if reject_nginx else '0', TEST_BACKUP_VALUE=backup, APP_USER='pishkan', APP_GROUP='pishkan', SERVICE_NAME='pishkan-api')
        call = 'cmd_provision' if mode == 'provision' else f'apply_nginx_config "{self.new}" gate'
        return subprocess.run(['bash', '-c', setup + '\n' + sections + '\n' + call],
                              text=True, capture_output=True, env=env)

    def test_old_current_upgrades_using_new_script_and_its_snippets(self):
        result = self.run_flow(self.new / 'scripts')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual((self.nginx / 'snippets/pishkan-static-security.conf').read_text(),
                         (self.new / 'deploy/nginx/snippets/pishkan-static-security.conf').read_text())
        self.assertIn('reload nginx', (self.root / 'systemctl.log').read_text())

    def test_upgrades_default_backup_path_but_leaves_custom_paths_alone(self):
        result = self.run_flow(self.new / 'scripts', backup='/var/backups/pishkan')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / 'backup-created').read_text().strip(), '/var/backups/pishkan pishkan pishkan')
        self.assertEqual((self.root / 'environment-updates').read_text().strip(), 'BACKUP_DIR=/var/backups/pishkan/app')
        (self.root / 'backup-created').unlink()
        (self.root / 'environment-updates').unlink()
        result = self.run_flow(self.new / 'scripts', backup='/custom/backups')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / 'backup-created').exists())
        self.assertFalse((self.root / 'environment-updates').exists())

    def test_standalone_cli_uses_current(self):
        self.current.unlink()
        self.current.symlink_to(self.new, target_is_directory=True)
        result = self.run_flow(self.root / 'usr/local/bin')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.nginx / 'snippets/pishkan-static-security.conf').exists())

    def test_missing_new_snippet_fails_before_any_nginx_changes(self):
        (self.new / 'deploy/nginx/snippets/pishkan-static-security.conf').unlink()
        result = self.run_flow(self.new / 'scripts')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Missing nginx deployment file:', result.stderr)
        self.assertEqual((self.nginx / 'snippets/pishkan-proxy.conf').read_text(), '# old proxy\n')
        self.assertEqual((self.nginx / 'sites-available/old.conf').read_text(), 'server { listen 127.0.0.1:18181; }\n')
        self.assertFalse((self.root / 'systemctl.log').exists())

    def test_nginx_rejection_restores_previous_configuration(self):
        result = self.run_flow(self.new / 'scripts', reject_nginx=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('synthetic invalid config', result.stdout + result.stderr)
        self.assertEqual((self.nginx / 'sites-available/old.conf').read_text(), 'server { listen 127.0.0.1:18181; }\n')
        self.assertEqual((self.nginx / 'snippets/pishkan-proxy.conf').read_text(), '# old proxy\n')
        self.assertFalse((self.nginx / 'snippets/pishkan-static-security.conf').exists())
        self.assertFalse((self.root / 'systemctl.log').exists())

    def test_preflight_restores_existing_configuration(self):
        result = self.run_flow(self.new / 'scripts', mode='gate')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.nginx / 'sites-available/old.conf').read_text(), 'server { listen 127.0.0.1:18181; }\n')
        self.assertEqual((self.nginx / 'snippets/pishkan-proxy.conf').read_text(), '# old proxy\n')
        self.assertFalse((self.nginx / 'snippets/pishkan-static-security.conf').exists())
        self.assertFalse((self.root / 'systemctl.log').exists())




@unittest.skipUnless(os.environ.get('PISHKAN_TEST_NGINX'), 'set PISHKAN_TEST_NGINX to run live nginx tests')
class RealNginxHeadersTest(unittest.TestCase):
    def test_http_and_tls_render_and_serve_static_headers(self):
        nginx = os.environ['PISHKAN_TEST_NGINX']
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for sub in ['logs', 'snippets', 'web/assets', 'acme']:
                (root / sub).mkdir(parents=True, exist_ok=True)
            (root / 'web/index.html').write_text('<html>fixture</html>')
            (root / 'web/assets/test.js').write_text('void 0;')
            for snippet in (ROOT / 'deploy/nginx/snippets').glob('*.conf'):
                shutil.copy(snippet, root / 'snippets' / snippet.name)
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                            '-keyout', str(root / 'key.pem'), '-out', str(root / 'cert.pem'),
                            '-days', '1', '-subj', '/CN=localhost'], check=True, capture_output=True)
            def free_port():
                with socket.socket() as sock:
                    sock.bind(('127.0.0.1', 0))
                    return sock.getsockname()[1]
            http_port, tls_port = free_port(), free_port()
            while tls_port == http_port:
                tls_port = free_port()
            shared = (ROOT / 'deploy/nginx/pishkan-shared.conf').read_text().replace('__API_PORT__', '3000')
            template = (ROOT / 'deploy/nginx/pishkan.conf').read_text()
            template = template.replace('/etc/nginx/snippets', str(root / 'snippets'))
            template = template.replace('/var/log/nginx', str(root / 'logs'))
            def render(port, tls):
                ssl_lines = (f'    ssl_certificate {root}/cert.pem;\n'
                             f'    ssl_certificate_key {root}/key.pem;\n') if tls else ''
                replacements = {'__LISTEN__': f'    listen 127.0.0.1:{port}' + (' ssl http2;' if tls else ';'),
                    '__SSL__': ssl_lines, '__SERVER_NAME__': 'localhost', '__WEB_ROOT__': str(root / 'web'),
                    '__ACME_ROOT__': str(root / 'acme'), '__API_PORT__': '3000',
                    '__REDIRECT__': '', '__BLOG_REDIRECT__': ''}
                result = template
                for key, val in replacements.items():
                    result = result.replace(key, val)
                return result
            conf = root / 'nginx.conf'
            conf.write_text(f'error_log {root}/logs/error.log; pid {root}/nginx.pid; events {{}} http {{\n'
                            + shared + render(http_port, False) + render(tls_port, True) + '\n}')
            subprocess.run([nginx, '-t', '-p', directory, '-c', str(conf)], check=True, capture_output=True)
            process = subprocess.Popen([nginx, '-p', directory, '-c', str(conf), '-g', 'daemon off;'],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            try:
                context = ssl._create_unverified_context()
                def fetch(url):
                    try:
                        return urllib.request.urlopen(url, context=context, timeout=3)
                    except urllib.error.HTTPError as response:
                        return response
                for attempt in range(30):
                    try:
                        with fetch(f'http://127.0.0.1:{http_port}/') as response:
                            self.assertEqual(response.status, 200)
                        break
                    except urllib.error.URLError:
                        if process.poll() is not None or attempt == 29:
                            raise
                        time.sleep(0.1)
                for scheme, port in [('http', http_port), ('https', tls_port)]:
                    for path, status in [('/', 200), ('/assets/test.js', 200), ('/assets/missing.js', 404), ('/sw.js', 404)]:
                        with fetch(f'{scheme}://127.0.0.1:{port}{path}') as response:
                            self.assertEqual(response.status, status)
                            self.assertEqual(response.headers.get('X-Content-Type-Options'), 'nosniff')
                            self.assertIn("frame-ancestors 'self'", response.headers.get('Content-Security-Policy', ''))
                            hsts = response.headers.get('Strict-Transport-Security')
                            if scheme == 'https':
                                self.assertIn('max-age=31536000', hsts or '')
                            else:
                                self.assertIsNone(hsts)
            finally:
                process.terminate()
                process.communicate(timeout=10)


if __name__ == '__main__':
    unittest.main()
