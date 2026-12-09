#!/usr/bin/env python3
"""Isolated real-nginx trace test. Set PISHKAN_NGINX_BIN to an nginx binary.

Uses only temporary files and loopback. It does not touch system nginx or the
live server. Tests the shipped shared map/log format and proxy snippet.
"""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = Path(__file__).resolve().parents[2]
NGINX = os.environ.get('PISHKAN_NGINX_BIN', 'nginx')

class Backend(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(401 if self.headers.get('X-Test-Status') == '401' else 200)
        self.send_header('Content-Type', 'text/plain')
        self.end_headers()
        self.wfile.write((self.headers.get('X-Request-Id') or '').encode())
    def log_message(self, *_):
        pass

def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]

def fetch(url, headers):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=5) as res:
            return res.status, res.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()

def main():
    backend = HTTPServer(('127.0.0.1', 0), Backend)
    thread = threading.Thread(target=backend.serve_forever, daemon=True)
    thread.start()
    with tempfile.TemporaryDirectory(prefix='pishkan-nginx-trace-') as tmp:
        tmp = Path(tmp)
        access = tmp / 'access.log'
        (tmp / 'logs').mkdir()
        shared = (ROOT / 'deploy/nginx/pishkan-shared.conf').read_text().replace('__API_PORT__', str(backend.server_port))
        (tmp / 'shared.conf').write_text(shared)
        proxy = ROOT / 'deploy/nginx/snippets/pishkan-proxy.conf'
        web_port = port()
        conf = tmp / 'nginx.conf'
        conf.write_text(f'''daemon off;
pid {tmp}/nginx.pid;
error_log {tmp}/error.log info;
events {{ worker_connections 128; }}
http {{
  include {tmp}/shared.conf;
  server {{
    listen 127.0.0.1:{web_port};
    access_log {access} pishkan_trace if=$pishkan_trace_write;
    location /api/ {{ proxy_pass http://pishkan_api; include {proxy}; }}
    location / {{ return 200 'ok'; }}
  }}
}}
''')
        check = subprocess.run([NGINX, '-t', '-p', str(tmp), '-c', str(conf)], capture_output=True, text=True)
        if check.returncode:
            raise AssertionError(check.stderr)
        proc = subprocess.Popen([NGINX, '-p', str(tmp), '-c', str(conf)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        try:
            # Wait for a listener, bounded; no production network is involved.
            for _ in range(100):
                if proc.poll() is not None:
                    raise AssertionError(proc.stderr.read())
                try:
                    with socket.create_connection(('127.0.0.1', web_port), timeout=0.1):
                        break
                except OSError:
                    time.sleep(0.02)
            else:
                raise AssertionError('nginx did not start')
            base = f'http://127.0.0.1:{web_port}'
            secret = 'SENSITIVE_PATH_TOKEN_987'
            status, trace_id = fetch(f'{base}/api/payments/{secret}?token=QUERY_SECRET', {
                'X-Request-Id': 'CLIENT_SUPPLIED_SECRET', 'CF-Ray': 'abcdef1234567890-LHR',
            })
            assert status == 200 and len(trace_id) == 32 and all(c in '0123456789abcdef' for c in trace_id)
            assert trace_id != 'CLIENT_SUPPLIED_SECRET'
            status, _ = fetch(f'{base}/api/auth/staff/login', {})
            assert status == 200
            status, failed_id = fetch(f'{base}/api/auth/staff/login?password=HIDDEN', {'X-Test-Status': '401'})
            assert status == 401
            for _ in range(50):
                rows = access.read_text().splitlines() if access.exists() else []
                if len(rows) >= 2:
                    break
                time.sleep(0.02)
            assert len(rows) == 2, rows
            first, second = map(json.loads, rows)
            assert first['request'] == trace_id and first['group'] == 'finance' and first['status'] == 200
            assert first['ray'] == 'abcdef1234567890-LHR' and first['upstream_status'] == '200'
            assert second['request'] == failed_id and second['group'] == 'auth_login' and second['status'] == 401
            assert all(value not in '\n'.join(rows) for value in [secret, 'QUERY_SECRET', 'CLIENT_SUPPLIED_SECRET', 'HIDDEN'])
            print('PASS: nginx request correlation, safe format, login exclusion and failed login visibility')
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            backend.shutdown()
            backend.server_close()

if __name__ == '__main__':
    main()
