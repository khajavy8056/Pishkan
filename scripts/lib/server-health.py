#!/usr/bin/env python3
"""Pishkan server status dashboard + intelligent auto-repair (Linux/Ubuntu).

Modes:
  --mode status   Read-only dashboard with health score
  --mode repair   Diagnose, apply safe repairs, re-check, report

The script is intentionally dependency-free (stdlib only) and degrades
gracefully when a tool/service is unavailable.
"""
from __future__ import annotations

import argparse
import json
import os
import pwd
import grp
import re
import shutil
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone

# ----------------------------- formatting ----------------------------------

USE_COLOR = sys.stdout.isatty() and not os.environ.get('NO_COLOR')
RESET = '\033[0m' if USE_COLOR else ''
BOLD = '\033[1m' if USE_COLOR else ''
DIM = '\033[2m' if USE_COLOR else ''
RED = '\033[31m' if USE_COLOR else ''
GREEN = '\033[32m' if USE_COLOR else ''
YELLOW = '\033[33m' if USE_COLOR else ''
CYAN = '\033[36m' if USE_COLOR else ''
MAGENTA = '\033[35m' if USE_COLOR else ''
GRAY = '\033[90m' if USE_COLOR else ''


def c(text, color):
    return f"{color}{text}{RESET}" if USE_COLOR else str(text)


def bar(percent, width=20):
    if percent is None:
        return '[' + ('?' * width) + ']'
    p = max(0.0, min(100.0, float(percent)))
    filled = int(round((p / 100.0) * width))
    return '[' + ('█' * filled) + ('░' * (width - filled)) + ']'


def status_color(status):
    return {
        'ok': GREEN,
        'good': GREEN,
        'warn': YELLOW,
        'warning': YELLOW,
        'crit': RED,
        'critical': RED,
        'unknown': GRAY,
        'na': GRAY,
        'fixed': GREEN,
        'skipped': YELLOW,
        'failed': RED,
    }.get(str(status).lower(), '')


def status_label(status):
    return {
        'ok': 'OK',
        'good': 'OK',
        'warn': 'WARN',
        'warning': 'WARN',
        'crit': 'CRIT',
        'critical': 'CRIT',
        'unknown': 'UNKNOWN',
        'na': 'N/A',
        'fixed': 'FIXED',
        'skipped': 'SKIPPED',
        'failed': 'FAILED',
    }.get(str(status).lower(), str(status).upper())


def badge(status):
    label = status_label(status)
    return c(f'[{label}]', status_color(status))


def fmt_bytes(n):
    if n is None:
        return 'unknown'
    units = ['B', 'KB', 'MB', 'GB', 'TB']
    v = float(n)
    for u in units:
        if abs(v) < 1024 or u == units[-1]:
            if u in ('B', 'KB'):
                return f"{v:.0f} {u}"
            return f"{v:.1f} {u}"
        v /= 1024
    return f"{v:.1f} TB"


def fmt_pct(v):
    if v is None:
        return 'unknown'
    return f"{v:.1f}%"


def trunc(s, n=120):
    s = str(s or '')
    return s if len(s) <= n else s[: n - 1] + '…'


def now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds')


def run(cmd, timeout=15, env=None, check=False, input_text=None):
    if isinstance(cmd, str):
        shell = True
    else:
        shell = False
    try:
        p = subprocess.run(
            cmd,
            shell=shell,
            input=input_text,
            text=True,
            capture_output=True,
            timeout=timeout,
            env=env,
        )
        return p.returncode, (p.stdout or '').strip(), (p.stderr or '').strip()
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or '') if isinstance(e.stdout, str) else ''
        err = (e.stderr or '') if isinstance(e.stderr, str) else ''
        return 124, out.strip(), (err.strip() or f'timeout after {timeout}s')
    except Exception as e:
        return 127, '', str(e)


def which(name):
    return shutil.which(name)


def read_file(path, default=''):
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            return f.read()
    except Exception:
        return default


def file_exists(path):
    try:
        return os.path.exists(path)
    except Exception:
        return False


def is_root():
    try:
        return os.geteuid() == 0
    except Exception:
        return False


def safe_int(v, default=None):
    try:
        return int(v)
    except Exception:
        return default


def safe_float(v, default=None):
    try:
        return float(v)
    except Exception:
        return default


# ---------------------------- config/context --------------------------------

def load_env_file(path):
    env = {}
    if not path or not os.path.exists(path):
        return env
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                k = k.strip()
                v = v.strip()
                if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
                    v = v[1:-1]
                env[k] = v
    except Exception:
        pass
    return env


def detect_context():
    ctx = {}
    ctx['config_dir'] = os.environ.get('CONFIG_DIR', '/etc/pishkan')
    ctx['env_file'] = os.environ.get('PISHKAN_ENV_FILE') or os.environ.get('ENV_FILE') or os.path.join(ctx['config_dir'], 'pishkan.env')
    ctx['env'] = load_env_file(ctx['env_file'])
    env = ctx['env']
    ctx['service_name'] = os.environ.get('SERVICE_NAME', 'pishkan-api')
    ctx['app_root'] = os.environ.get('APP_ROOT', '/opt/pishkan')
    ctx['current_link'] = os.environ.get('CURRENT_LINK', os.path.join(ctx['app_root'], 'current'))
    ctx['backup_dir'] = os.environ.get('BACKUP_DIR', '/var/backups/pishkan')
    ctx['upload_dir'] = env.get('UPLOAD_DIR') or os.environ.get('UPLOAD_DIR', '/var/lib/pishkan/uploads')
    ctx['log_dir'] = env.get('LOG_DIR') or os.environ.get('LOG_DIR') or '/var/log/pishkan'
    ctx['domain'] = env.get('DOMAIN', '')
    ctx['app_url'] = env.get('APP_URL', '')
    ctx['api_port'] = env.get('PORT', '3000')
    ctx['db_host'] = env.get('DB_HOST', '127.0.0.1')
    ctx['db_port'] = env.get('DB_PORT', '5432')
    ctx['db_name'] = env.get('DB_NAME', 'pishkan')
    ctx['db_user'] = env.get('DB_USER', 'pishkan')
    ctx['db_password'] = env.get('DB_PASSWORD', '')
    ctx['mail_root'] = '/opt/pishkan/mail'
    ctx['mail_env'] = load_env_file(os.path.join(ctx['mail_root'], 'mail.env'))
    ctx['mail_domain'] = ctx['mail_env'].get('MAIL_DOMAIN', '')
    ctx['mail_hostname'] = ctx['mail_env'].get('MAIL_HOSTNAME', 'mail')
    # If deploy.conf exists, prefer it for domain.
    deploy_candidates = [
        os.path.join(ctx.get('config_dir', '/etc/pishkan'), 'deploy.conf'),
        '/etc/pishkan/deploy.conf',
        os.path.join(ctx['app_root'], 'deploy.conf'),
    ]
    seen_dc = set()
    for dconf in deploy_candidates:
        if dconf in seen_dc:
            continue
        seen_dc.add(dconf)
        if os.path.exists(dconf):
            dc = load_env_file(dconf)
            if dc.get('DOMAIN'):
                ctx['domain'] = ctx['domain'] or dc.get('DOMAIN', '')
            if dc.get('APP_URL'):
                ctx['app_url'] = ctx['app_url'] or dc.get('APP_URL', '')
            ctx['deploy_conf'] = dconf
            ctx['deploy'] = dc
            break
    else:
        ctx['deploy_conf'] = ''
        ctx['deploy'] = {}

    # version / release info (best-effort)
    ctx['app_version'] = env.get('APP_VERSION', '')
    current_link = ctx.get('current_link', '/opt/pishkan/current')
    for candidate in [os.path.join(current_link, '.release-commit'), os.path.join(ctx.get('app_root','/opt/pishkan'), 'current', '.release-commit')]:
        if os.path.exists(candidate):
            ctx['release_commit'] = read_file(candidate).strip()[:64]
            break
    else:
        ctx['release_commit'] = ''
    # release name from symlink
    try:
        if os.path.islink(current_link):
            ctx['release_name'] = os.path.basename(os.path.realpath(current_link))
        else:
            ctx['release_name'] = ''
    except Exception:
        ctx['release_name'] = ''
    return ctx


# ----------------------------- collectors ----------------------------------

def collect_cpu(sample_seconds=0.5):
    data = {
        'cores': os.cpu_count() or 0,
        'load1': None, 'load5': None, 'load15': None,
        'usage_percent': None,
        'status': 'unknown',
        'issues': [],
    }
    try:
        with open('/proc/loadavg', 'r', encoding='utf-8') as f:
            parts = f.read().split()
        if len(parts) >= 3:
            data['load1'] = safe_float(parts[0])
            data['load5'] = safe_float(parts[1])
            data['load15'] = safe_float(parts[2])
    except Exception:
        pass

    def read_stat():
        try:
            with open('/proc/stat', 'r', encoding='utf-8') as f:
                for line in f:
                    if line.startswith('cpu '):
                        vals = [float(x) for x in line.split()[1:]]
                        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)  # idle + iowait
                        total = sum(vals)
                        return total, idle
        except Exception:
            return None
        return None

    s1 = read_stat()
    if s1:
        time.sleep(sample_seconds)
        s2 = read_stat()
        if s2:
            total = s2[0] - s1[0]
            idle = s2[1] - s1[1]
            if total > 0:
                data['usage_percent'] = max(0.0, min(100.0, ((total - idle) / total) * 100.0))

    # Status scoring heuristics
    usage = data['usage_percent']
    cores = data['cores'] or 1
    load1 = data['load1']
    if usage is None and load1 is None:
        data['status'] = 'unknown'
    else:
        data['status'] = 'ok'
        if usage is not None:
            if usage >= 90:
                data['status'] = 'crit'
                data['issues'].append(f'CPU usage is critically high ({usage:.1f}%).')
            elif usage >= 75:
                data['status'] = 'warn'
                data['issues'].append(f'CPU usage is high ({usage:.1f}%).')
        if load1 is not None and cores:
            if load1 >= cores * 2:
                data['status'] = 'crit'
                data['issues'].append(f'Load average is high ({load1:.2f} on {cores} cores).')
            elif load1 >= cores * 1.2 and data['status'] != 'crit':
                data['status'] = 'warn'
                data['issues'].append(f'Load average is elevated ({load1:.2f} on {cores} cores).')
    return data


def collect_memory():
    data = {
        'ram_total': None, 'ram_available': None, 'ram_used': None, 'ram_percent': None,
        'swap_total': None, 'swap_free': None, 'swap_used': None, 'swap_percent': None,
        'status': 'unknown', 'issues': [],
    }
    meminfo = {}
    try:
        with open('/proc/meminfo', 'r', encoding='utf-8') as f:
            for line in f:
                if ':' in line:
                    k, v = line.split(':', 1)
                    parts = v.strip().split()
                    if parts:
                        # values are kB
                        meminfo[k.strip()] = safe_int(parts[0], 0) * 1024
    except Exception:
        return data

    total = meminfo.get('MemTotal')
    avail = meminfo.get('MemAvailable')
    if total:
        data['ram_total'] = total
        data['ram_available'] = avail
        if avail is not None:
            used = total - avail
            data['ram_used'] = used
            data['ram_percent'] = (used / total) * 100 if total else None

    st = meminfo.get('SwapTotal')
    sf = meminfo.get('SwapFree')
    if st is not None:
        data['swap_total'] = st
        data['swap_free'] = sf
        su = st - (sf or 0)
        data['swap_used'] = su
        data['swap_percent'] = (su / st) * 100 if st else 0.0

    if data['ram_percent'] is None:
        data['status'] = 'unknown'
        return data

    rp = data['ram_percent']
    sp = data['swap_percent'] or 0
    data['status'] = 'ok'
    if rp >= 95:
        data['status'] = 'crit'
        data['issues'].append(f'RAM usage is critical ({rp:.1f}%).')
    elif rp >= 85:
        data['status'] = 'warn'
        data['issues'].append(f'RAM usage is high ({rp:.1f}%).')
    if data['swap_total'] and data['swap_total'] > 0:
        if sp >= 80 and rp >= 85:
            if data['status'] != 'crit':
                data['status'] = 'warn'
            data['issues'].append(f'Swap usage is also high ({sp:.1f}%).')
    return data


def collect_disks():
    data = {'partitions': [], 'status': 'unknown', 'issues': []}
    seen = set()
    rows = []
    # Prefer df for mounted real partitions
    rc, out, _ = run(['df', '-P', '-B1', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay'], timeout=10)
    if rc == 0 and out:
        lines = out.splitlines()[1:]
        for line in lines:
            parts = line.split()
            if len(parts) < 6:
                continue
            fs, blocks, used, avail, pcent, mount = parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]
            if not fs.startswith('/'):
                continue
            key = (fs, mount)
            if key in seen:
                continue
            seen.add(key)
            total = safe_int(blocks)
            used_n = safe_int(used)
            avail_n = safe_int(avail)
            percent = safe_float(pcent.rstrip('%'))
            if total is None or total <= 0:
                continue
            rows.append({
                'filesystem': fs,
                'mount': mount,
                'total': total,
                'used': used_n,
                'available': avail_n,
                'percent': percent,
            })
    # fallback for /
    if not rows:
        try:
            st = os.statvfs('/')
            total = st.f_frsize * st.f_blocks
            avail = st.f_frsize * st.f_bavail
            used = total - avail
            pct = (used / total * 100) if total else None
            rows.append({'filesystem': '/', 'mount': '/', 'total': total, 'used': used, 'available': avail, 'percent': pct})
        except Exception:
            pass

    # de-dup by mount point preference; keep important mounts
    important = {'/', '/var', '/home', '/opt', '/var/lib', '/var/backups', '/boot'}
    filtered = []
    seen_mounts = set()
    for r in rows:
        if r['mount'] in seen_mounts:
            continue
        seen_mounts.add(r['mount'])
        filtered.append(r)
    # keep / plus any >= 1G or important
    final = []
    for r in filtered:
        if r['mount'] in important or (r.get('total') or 0) >= 1024**3 or len(filtered) <= 6:
            final.append(r)
    data['partitions'] = final[:12]

    worst = 'ok'
    for r in data['partitions']:
        pct = r.get('percent')
        if pct is None:
            continue
        if pct >= 95:
            worst = 'crit'
            data['issues'].append(f"Disk {r['mount']} is almost full ({pct:.1f}%).")
        elif pct >= 85 and worst != 'crit':
            worst = 'warn'
            data['issues'].append(f"Disk {r['mount']} is running low ({pct:.1f}%).")
        # inode check? best-effort
    if not data['partitions']:
        data['status'] = 'unknown'
    else:
        data['status'] = worst
    return data

def collect_network():
    data = {
        'hostname': None,
        'primary_ip': None,
        'ips': [],
        'default_route': None,
        'rx_bytes': None,
        'tx_bytes': None,
        'interfaces': [],
        'status': 'unknown',
        'issues': [],
    }
    try:
        data['hostname'] = socket.gethostname()
    except Exception:
        pass

    # IP addresses
    rc, out, _ = run(['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'], timeout=5)
    if rc == 0:
        ips = []
        for line in out.splitlines():
            m = re.search(r'\binet\s+([0-9.]+)/\d+', line)
            if m:
                ips.append(m.group(1))
        data['ips'] = ips
        data['primary_ip'] = ips[0] if ips else None

    # Default route
    rc, out, _ = run(['ip', 'route', 'show', 'default'], timeout=5)
    if rc == 0 and out:
        data['default_route'] = out.splitlines()[0].strip()[:160]

    # Traffic (aggregate non-lo interfaces)
    try:
        with open('/proc/net/dev', 'r', encoding='utf-8') as f:
            lines = f.read().splitlines()[2:]
        rx_total = 0
        tx_total = 0
        for line in lines:
            if ':' not in line:
                continue
            iface, rest = line.split(':', 1)
            iface = iface.strip()
            if iface == 'lo':
                continue
            cols = rest.split()
            if len(cols) >= 16:
                rx = safe_int(cols[0], 0)
                tx = safe_int(cols[8], 0)
                rx_total += rx
                tx_total += tx
                data['interfaces'].append({'name': iface, 'rx_bytes': rx, 'tx_bytes': tx})
        data['rx_bytes'] = rx_total
        data['tx_bytes'] = tx_total
    except Exception:
        pass

    # Basic connectivity
    data['dns_ok'] = None
    data['internet_ok'] = None
    try:
        socket.getaddrinfo('github.com', 443, proto=socket.IPPROTO_TCP)
        data['dns_ok'] = True
    except Exception:
        data['dns_ok'] = False

    rc, _, _ = run(['ping', '-c', '1', '-W', '2', '1.1.1.1'], timeout=5)
    data['internet_ok'] = (rc == 0)

    if data['primary_ip'] or data['interfaces']:
        data['status'] = 'ok'
    else:
        data['status'] = 'warn'
        data['issues'].append('No valid IP address or network interface was detected.')

    if data['dns_ok'] is False:
        data['status'] = 'warn'
        data['issues'].append('DNS resolution failed (sample: github.com).')
    if data['internet_ok'] is False:
        if data['status'] != 'crit':
            data['status'] = 'warn'
        data['issues'].append('Internet/ICMP reachability to 1.1.1.1 failed (ICMP may be blocked).')
    return data


def collect_system():
    data = {
        'uptime_seconds': None,
        'uptime_human': None,
        'top_cpu': [],
        'top_mem': [],
        'status': 'unknown',
        'issues': [],
    }
    try:
        with open('/proc/uptime', 'r', encoding='utf-8') as f:
            up = safe_float(f.read().split()[0])
        if up is not None:
            data['uptime_seconds'] = int(up)
            days = int(up // 86400)
            hours = int((up % 86400) // 3600)
            mins = int((up % 3600) // 60)
            parts = []
            if days: parts.append(f'{days}d')
            if hours: parts.append(f'{hours}h')
            parts.append(f'{mins}m')
            data['uptime_human'] = ' '.join(parts)
    except Exception:
        pass

    # Top CPU processes
    rc, out, _ = run(['ps', '-eo', 'pid,pcpu,pmem,comm', '--sort=-pcpu'], timeout=10)
    if rc == 0:
        lines = out.splitlines()[1:8]
        for line in lines:
            parts = line.split(None, 3)
            if len(parts) >= 4:
                data['top_cpu'].append({
                    'pid': parts[0], 'cpu': parts[1], 'mem': parts[2], 'cmd': parts[3][:40],
                })

    rc, out, _ = run(['ps', '-eo', 'pid,pmem,pcpu,comm', '--sort=-pmem'], timeout=10)
    if rc == 0:
        lines = out.splitlines()[1:8]
        for line in lines:
            parts = line.split(None, 3)
            if len(parts) >= 4:
                data['top_mem'].append({
                    'pid': parts[0], 'mem': parts[1], 'cpu': parts[2], 'cmd': parts[3][:40],
                })

    if data['uptime_seconds'] is not None:
        data['status'] = 'ok'
    else:
        data['status'] = 'unknown'
    return data

def _systemctl_is_active(name):
    rc, out, _ = run(['systemctl', 'is-active', name], timeout=8)
    return rc == 0 and out.strip() == 'active'


def _systemctl_is_enabled(name):
    rc, out, _ = run(['systemctl', 'is-enabled', name], timeout=8)
    return rc == 0


def _systemctl_status(name):
    rc, out, _ = run(['systemctl', 'is-active', name], timeout=8)
    state = out.strip() if out.strip() else ('active' if rc == 0 else 'unknown')
    # detect not-found/load state
    load = 'unknown'
    rc2, out2, _ = run(['systemctl', 'show', name, '--property=LoadState'], timeout=8)
    if rc2 == 0 and '=' in out2:
        load = out2.strip().split('=', 1)[1].strip() or 'unknown'
    if load == 'not-found':
        state = 'not-found'
    enabled = _systemctl_is_enabled(name)
    return {'name': name, 'active': state == 'active', 'state': state, 'enabled': enabled, 'load': load}


def collect_database(ctx):
    data = {
        'service': None,
        'connection': None,
        'version': None,
        'status': 'unknown',
        'issues': [],
    }
    # Service status (common names)
    svc_candidates = ['postgresql', 'postgresql@14-main', 'postgresql@15-main', 'postgresql@16-main']
    svc_found = None
    for s in svc_candidates:
        rc, out, _ = run(['systemctl', 'is-active', s], timeout=8)
        if out.strip() in ('active', 'inactive', 'failed', 'activating'):
            svc_found = s
            data['service'] = {'name': s, 'state': out.strip(), 'active': out.strip() == 'active'}
            if out.strip() == 'active':
                break
    if not svc_found:
        # try generic
        rc, out, _ = run(['systemctl', 'is-active', 'postgresql'], timeout=8)
        data['service'] = {'name': 'postgresql', 'state': out.strip() or 'unknown', 'active': rc == 0}

    # Real connection test
    if which('psql'):
        env = os.environ.copy()
        if ctx.get('db_password'):
            env['PGPASSWORD'] = ctx['db_password']
        host = ctx.get('db_host', '127.0.0.1')
        port = str(ctx.get('db_port', '5432'))
        dbname = ctx.get('db_name', 'pishkan')
        user = ctx.get('db_user', 'pishkan')
        rc, out, err = run(['psql', '-h', host, '-p', port, '-U', user, '-d', dbname, '-tAc', 'SELECT 1'], timeout=10, env=env)
        if rc == 0 and out.strip() == '1':
            data['connection'] = {'ok': True, 'detail': f'Connection OK: {dbname}@{host}:{port}.'}
        else:
            # Don't leak password/error details
            err_short = trunc(err.splitlines()[-1] if err else 'connection failed', 120)
            data['connection'] = {'ok': False, 'detail': f'Database connection failed ({err_short}).'}
        # Version (best effort)
        rc2, out2, _ = run(['psql', '-h', host, '-p', port, '-U', user, '-d', dbname, '-tAc', 'SHOW server_version;'], timeout=8, env=env)
        if rc2 == 0 and out2.strip():
            data['version'] = out2.strip()[:40]
    else:
        data['connection'] = {'ok': None, 'detail': 'psql is not installed; direct connection test was not possible.'}

    svc_active = bool(data.get('service', {}).get('active'))
    conn_ok = data.get('connection', {}).get('ok')

    if conn_ok is True:
        data['status'] = 'ok'
    elif conn_ok is False and svc_active:
        data['status'] = 'crit'
        data['issues'].append('PostgreSQL service is active but the real database connection failed.')
    elif conn_ok is False and not svc_active:
        data['status'] = 'crit'
        data['issues'].append('PostgreSQL is inactive and the database connection is unavailable.')
    elif svc_active and conn_ok is None:
        data['status'] = 'warn'
        data['issues'].append('PostgreSQL service is active but direct connection test was not performed.')
    elif not svc_active:
        state = (data.get('service') or {}).get('state', 'unknown')
        if state == 'unknown':
            data['status'] = 'unknown'
            data['issues'].append('PostgreSQL status is unknown.')
        else:
            data['status'] = 'crit'
            data['issues'].append(f'PostgreSQL service is not active (state={state}).')
    else:
        data['status'] = 'unknown'
    return data


def collect_website(ctx):
    data = {
        'api_local': None,
        'nginx': None,
        'nginx_config': None,
        'public_site': None,
        'public_api': None,
        'dns': None,
        'ssl': None,
        'status': 'unknown',
        'issues': [],
    }

    # Local API health
    port = str(ctx.get('api_port', '3000'))
    health_url = f'http://127.0.0.1:{port}/api/health'
    if which('curl'):
        rc, out, err = run(['curl', '-fsS', '--max-time', '5', health_url], timeout=10)
        if rc == 0:
            data['api_local'] = {'ok': True, 'detail': f'API local health OK ({health_url})'}
        else:
            data['api_local'] = {'ok': False, 'detail': f'Local API health check failed ({health_url})'}
    else:
        data['api_local'] = {'ok': None, 'detail': 'curl is not installed; local health check was not performed.'}

    # Nginx service
    if which('nginx') or os.path.exists('/etc/nginx/nginx.conf'):
        rc, out, _ = run(['systemctl', 'is-active', 'nginx'], timeout=8)
        data['nginx'] = {'active': rc == 0, 'state': out.strip() or 'unknown'}
        rc2, out2, err2 = run(['nginx', '-t'], timeout=15)
        if rc2 == 0:
            data['nginx_config'] = {'ok': True, 'detail': 'Nginx configuration is valid.'}
        else:
            last = (err2 or out2).splitlines()[-1] if (err2 or out2) else 'nginx -t failed'
            data['nginx_config'] = {'ok': False, 'detail': f'Nginx configuration is invalid: {trunc(last, 140)}'}
    else:
        data['nginx'] = {'active': None, 'state': 'not-installed'}
        data['nginx_config'] = {'ok': None, 'detail': 'Nginx is not installed/found.'}

    # DNS / public checks (only if domain configured)
    domain = (ctx.get('domain') or '').strip()
    app_url = (ctx.get('app_url') or '').strip()
    if domain:
        # DNS resolve
        try:
            infos = socket.getaddrinfo(domain, 443, proto=socket.IPPROTO_TCP)
            addrs = sorted({i[4][0] for i in infos if i and i[4]})
            data['dns'] = {'ok': True, 'addresses': addrs[:5], 'detail': f'DNS resolved: {", ".join(addrs[:3])}'}
        except Exception as e:
            data['dns'] = {'ok': False, 'addresses': [], 'detail': f'DNS did not resolve for {domain}.'}

        # Public site/API check (best effort)
        if which('curl'):
            base = app_url.rstrip('/') if app_url else f'https://{domain}'
            # site
            rc, out, _ = run(['curl', '-k', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10', base + '/'], timeout=15)
            code = out.strip() if rc == 0 else '000'
            data['public_site'] = {'ok': code.startswith(('2', '3')), 'status_code': code, 'url': base + '/'}
            # api
            rc, out, _ = run(['curl', '-k', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10', base + '/api/health'], timeout=15)
            code = out.strip() if rc == 0 else '000'
            data['public_api'] = {'ok': code == '200', 'status_code': code, 'url': base + '/api/health'}
        else:
            data['public_site'] = {'ok': None, 'detail': 'curl is not installed.'}
            data['public_api'] = {'ok': None, 'detail': 'curl is not installed.'}

        # SSL cert (local letsencrypt)
        cert = f'/etc/letsencrypt/live/{domain}/fullchain.pem'
        if os.path.exists(cert) and which('openssl'):
            rc, out, _ = run(['openssl', 'x509', '-enddate', '-noout', '-in', cert], timeout=10)
            if rc == 0 and 'notAfter=' in out:
                end_raw = out.strip().split('=', 1)[1]
                data['ssl'] = {'ok': None, 'detail': f'Certificate found (expires: {end_raw})', 'path': cert, 'not_after': end_raw}
                # compute days
                try:
                    # format like 'Jun  8 12:00:00 2026 GMT'
                    end_dt = datetime.strptime(end_raw, '%b %d %H:%M:%S %Y %Z')
                    end_dt = end_dt.replace(tzinfo=timezone.utc)
                    days_left = (end_dt - datetime.now(timezone.utc)).days
                    data['ssl']['days_left'] = days_left
                    data['ssl']['ok'] = days_left >= 10
                    data['ssl']['detail'] = f'TLS certificate: {days_left} day(s) remaining (expires: {end_raw})'
                except Exception:
                    pass
            else:
                data['ssl'] = {'ok': None, 'detail': 'Certificate found but expiry date could not be read.'}
        else:
            if os.path.exists(cert):
                data['ssl'] = {'ok': None, 'detail': 'TLS certificate exists but openssl is not available.'}
            else:
                data['ssl'] = {'ok': None, 'detail': f'Local certificate file not found for {domain} (TLS may be disabled or external).'}
    else:
        data['dns'] = {'ok': None, 'detail': 'No domain configured.'}
        data['public_site'] = {'ok': None, 'detail': 'No domain configured.'}
        data['public_api'] = {'ok': None, 'detail': 'No domain configured.'}
        data['ssl'] = {'ok': None, 'detail': 'No domain configured.'}

    # Determine status
    crits = []
    warns = []
    if data['api_local'] and data['api_local'].get('ok') is False:
        crits.append('Local API is not responding with a healthy status.')
    if data['nginx'] and data['nginx'].get('active') is False and data['nginx'].get('state') != 'not-installed':
        crits.append('Nginx is not active.')
    if data['nginx_config'] and data['nginx_config'].get('ok') is False:
        crits.append('Nginx configuration is invalid.')
    if data['dns'] and data['dns'].get('ok') is False:
        warns.append('Domain DNS does not resolve.')
    if data['public_site'] and data['public_site'].get('ok') is False:
        warns.append(f"Public site check failed (HTTP {data['public_site'].get('status_code', '?')}).")
    if data['public_api'] and data['public_api'].get('ok') is False:
        warns.append(f"Public API check failed (HTTP {data['public_api'].get('status_code', '?')}).")
    if data['ssl'] and data['ssl'].get('ok') is False:
        warns.append('TLS certificate is expired or near expiry.')

    data['issues'].extend(crits)
    data['issues'].extend(warns)

    if crits:
        data['status'] = 'crit'
    elif warns:
        data['status'] = 'warn'
    elif any(v is None for v in [data.get('api_local', {}).get('ok') if isinstance(data.get('api_local'), dict) else None]):
        # some unknowns but no failures
        data['status'] = 'ok' if (data.get('api_local') or {}).get('ok') else 'unknown'
    else:
        data['status'] = 'ok'
    return data

def collect_services(ctx):
    data = {'items': [], 'docker': None, 'status': 'unknown', 'issues': []}
    # Core services (dependency order: DB -> web/proxy -> app -> support)
    preferred = ['postgresql', 'nginx', ctx.get('service_name', 'pishkan-api'), 'cron']
    service_names = []
    for n in preferred:
        if n and n not in service_names:
            service_names.append(n)
    timers = ['pishkan-backup.timer', 'pishkan-log-maintenance.timer']
    extra_services = ['docker']

    seen = set()
    for name in service_names:
        if name in seen: continue
        seen.add(name)
        # check if unit exists / state
        rc, out, _ = run(['systemctl', 'show', name, '--property=LoadState,ActiveState,SubState,UnitFileState'], timeout=8)
        info = {'name': name, 'type': 'service', 'active': False, 'state': 'unknown', 'enabled': None, 'load': 'unknown'}
        if rc == 0:
            props = {}
            for line in out.splitlines():
                if '=' in line:
                    k, v = line.split('=', 1)
                    props[k.strip()] = v.strip()
            info['load'] = props.get('LoadState', 'unknown')
            info['state'] = props.get('ActiveState', 'unknown')
            info['active'] = props.get('ActiveState') == 'active'
            ufs = props.get('UnitFileState', '')
            info['enabled'] = ufs in ('enabled', 'static', 'generated', 'indirect')
            info['unit_file_state'] = ufs
        data['items'].append(info)

    for name in timers:
        rc, out, _ = run(['systemctl', 'show', name, '--property=LoadState,ActiveState,SubState,UnitFileState'], timeout=8)
        info = {'name': name, 'type': 'timer', 'active': False, 'state': 'unknown', 'enabled': None, 'load': 'unknown'}
        if rc == 0:
            props = {}
            for line in out.splitlines():
                if '=' in line:
                    k, v = line.split('=', 1)
                    props[k.strip()] = v.strip()
            info['load'] = props.get('LoadState', 'unknown')
            info['state'] = props.get('ActiveState', 'unknown')
            info['active'] = props.get('ActiveState') == 'active'
            ufs = props.get('UnitFileState', '')
            info['enabled'] = ufs in ('enabled', 'static', 'generated', 'indirect')
            info['unit_file_state'] = ufs
        data['items'].append(info)

    # Docker (optional but important if used)
    if which('docker'):
        rc, out, _ = run(['systemctl', 'is-active', 'docker'], timeout=8)
        docker_active = rc == 0 and out.strip() == 'active'
        docker_info = {'installed': True, 'active': docker_active, 'state': out.strip() or 'unknown', 'containers': []}
        if docker_active:
            rc2, out2, _ = run(['docker', 'ps', '-a', '--format', '{{.Names}}\t{{.Status}}\t{{.State}}'], timeout=15)
            if rc2 == 0:
                for line in out2.splitlines():
                    parts = line.split('\t')
                    if len(parts) >= 3:
                        docker_info['containers'].append({'name': parts[0], 'status': parts[1], 'state': parts[2]})
        data['docker'] = docker_info
        data['items'].append({'name': 'docker', 'type': 'service', 'active': docker_active, 'state': docker_info['state'], 'enabled': _systemctl_is_enabled('docker'), 'load': 'loaded' if docker_info['state'] != 'unknown' else 'unknown'})
    else:
        data['docker'] = {'installed': False, 'active': None, 'state': 'not-installed', 'containers': []}

    # Status evaluation
    crits = []
    warns = []
    unknowns = []
    for item in data['items']:
        name = item['name']
        st = item.get('state')
        load = item.get('load')
        if load in ('not-found',):
            # Only crit for core expected services
            if name in (ctx.get('service_name', 'pishkan-api'), 'nginx', 'postgresql'):
                crits.append(f'Service {name} was not found (not-found).')
            elif name in ('cron', 'crond'):
                warns.append('cron service was not found (may be needed for system jobs).')
            continue
        if st == 'unknown':
            unknowns.append(f'Status of {name} is unknown.')
            continue
        if item['type'] == 'timer':
            if not item.get('active'):
                warns.append(f'Timer {name} is not active ({st}).')
            continue
        if not item.get('active'):
            # pishkan-api/nginx/postgresql are critical
            if name in (ctx.get('service_name', 'pishkan-api'), 'nginx', 'postgresql'):
                crits.append(f'Service {name} is not active ({st}).')
            elif name == 'docker':
                # docker may be optional; warn only
                warns.append(f'Docker service is not active ({st}).')
            else:
                warns.append(f'Service {name} is not active ({st}).')

    data['issues'].extend(crits)
    data['issues'].extend(warns)
    # unknowns are not "issues" to penalize as fake warnings, but we keep them visible
    data['unknown_issues'] = unknowns
    if crits:
        data['status'] = 'crit'
    elif warns:
        data['status'] = 'warn'
    elif unknowns and not any(it.get('active') for it in data['items']):
        data['status'] = 'unknown'
        if not data['issues']:
            data['issues'].append('Service status could not be determined (systemctl unavailable or unsupported environment).')
    elif unknowns:
        # mixed: some known, some unknown
        data['status'] = 'warn'
        data['issues'].extend(unknowns)
    elif data['items']:
        data['status'] = 'ok'
    else:
        data['status'] = 'unknown'
    return data


def collect_email(ctx):
    data = {
        'configured': False,
        'mail_env': None,
        'containers': [],
        'ports': {},
        'webmail': None,
        'status': 'unknown',
        'issues': [],
    }
    mail_root = ctx.get('mail_root', '/opt/pishkan/mail')
    env_file = os.path.join(mail_root, 'mail.env')
    compose = os.path.join(mail_root, 'docker-compose.mail.yml')
    data['configured'] = os.path.exists(env_file) or os.path.exists(compose)
    data['mail_env'] = {'path': env_file, 'exists': os.path.exists(env_file), 'domain': ctx.get('mail_domain') or None}

    if not data['configured']:
        data['status'] = 'unknown'
        data['issues'].append('Organizational email service is not configured/installed (or not used on this server).')
        return data

    # Docker container states
    if which('docker'):
        names = ['pishkan-mail', 'pishkan-webmail', 'pishkan-webmail-db']
        for name in names:
            rc, out, _ = run(['docker', 'inspect', '-f', '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.State.Running}}', name], timeout=10)
            if rc != 0:
                data['containers'].append({'name': name, 'exists': False, 'state': 'not-found', 'health': 'none', 'running': False})
            else:
                parts = out.strip().split('|')
                st = parts[0] if len(parts) > 0 else 'unknown'
                health = parts[1] if len(parts) > 1 else 'none'
                running = parts[2].lower() == 'true' if len(parts) > 2 else (st == 'running')
                data['containers'].append({'name': name, 'exists': True, 'state': st, 'health': health, 'running': running})
    else:
        data['issues'].append('Docker is not available; email container status cannot be checked.')

    # Ports (best effort)
    for label, host, port in [('smtp_25', '127.0.0.1', 25), ('smtps_465', '127.0.0.1', 465), ('submission_587', '127.0.0.1', 587), ('imaps_993', '127.0.0.1', 993), ('webmail_8081', '127.0.0.1', 8081)]:
        ok = False
        try:
            s = socket.create_connection((host, port), timeout=2)
            s.close()
            ok = True
        except Exception:
            ok = False
        data['ports'][label] = ok

    # Webmail local HTTP check
    if which('curl'):
        rc, out, _ = run(['curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', 'http://127.0.0.1:8081/'], timeout=8)
        code = out.strip() if rc == 0 else '000'
        data['webmail'] = {'ok': code.startswith(('2', '3')), 'status_code': code}

    crits = []
    warns = []
    for ctn in data['containers']:
        if not ctn.get('exists'):
            crits.append(f"Email container {ctn['name']} does not exist.")
        elif not ctn.get('running'):
            crits.append(f"Email container {ctn['name']} is not running ({ctn.get('state')}).")
        elif ctn.get('health') == 'unhealthy':
            warns.append(f"Email container {ctn['name']} is unhealthy.")

    # ports
    for k in ('smtps_465', 'submission_587', 'imaps_993'):
        if data['ports'].get(k) is False and any(c.get('running') for c in data['containers'] if c['name'] == 'pishkan-mail'):
            warns.append(f'Port {k} is not responding locally.')
    if data['ports'].get('webmail_8081') is False and any(c.get('running') for c in data['containers'] if c['name'] == 'pishkan-webmail'):
        warns.append('Webmail is not reachable on 127.0.0.1:8081.')

    data['issues'].extend(crits)
    data['issues'].extend(warns)
    if crits:
        data['status'] = 'crit'
    elif warns:
        data['status'] = 'warn'
    elif data['containers']:
        data['status'] = 'ok'
    else:
        data['status'] = 'unknown'
    return data


def collect_backup(ctx):
    data = {
        'last_backup': None,
        'count': 0,
        'timer': None,
        'service': None,
        'backup_dir': ctx.get('backup_dir'),
        'status': 'unknown',
        'issues': [],
    }
    bdir = ctx.get('backup_dir', '/var/backups/pishkan')
    if os.path.isdir(bdir):
        try:
            files = []
            for name in os.listdir(bdir):
                if name.startswith('pishkan-backup-') and (name.endswith('.tar.gz') or name.endswith('.pishkan.enc')):
                    p = os.path.join(bdir, name)
                    try:
                        st = os.stat(p)
                        files.append({'name': name, 'path': p, 'size': st.st_size, 'mtime': st.st_mtime})
                    except Exception:
                        pass
            files.sort(key=lambda x: x['mtime'], reverse=True)
            data['count'] = len(files)
            if files:
                last = files[0]
                age_hours = (time.time() - last['mtime']) / 3600
                data['last_backup'] = {
                    'name': last['name'],
                    'size': last['size'],
                    'mtime_iso': datetime.fromtimestamp(last['mtime']).astimezone().isoformat(timespec='seconds'),
                    'age_hours': round(age_hours, 1),
                }
        except Exception:
            pass

    # timer/service
    for name, kind in [('pishkan-backup.timer', 'timer'), ('pishkan-backup.service', 'service')]:
        info = {'name': name, 'exists': None, 'active': False, 'state': 'unknown'}
        if which('systemctl'):
            rc, out, _ = run(['systemctl', 'show', name, '--property=LoadState,ActiveState,SubState,UnitFileState'], timeout=8)
            if rc == 0:
                props = {}
                for line in out.splitlines():
                    if '=' in line:
                        k, v = line.split('=', 1)
                        props[k.strip()] = v.strip()
                info['exists'] = props.get('LoadState') != 'not-found'
                info['state'] = props.get('ActiveState', 'unknown')
                info['active'] = props.get('ActiveState') == 'active'
                info['enabled'] = props.get('UnitFileState') in ('enabled', 'static', 'indirect', 'generated')
            else:
                info['state'] = 'unknown'
        if kind == 'timer':
            data['timer'] = info
        else:
            data['service'] = info

    crits = []
    warns = []
    if data['last_backup'] is None:
        warns.append('No backup file was found.')
    else:
        age = data['last_backup'].get('age_hours')
        if age is not None and age > 48:
            crits.append(f"Last backup is {age:.1f} hours old (more than 48 hours).")
        elif age is not None and age > 26:
            warns.append(f"Last backup is {age:.1f} hours old.")

    timer = data.get('timer') or {}
    if timer.get('exists') is True and not timer.get('active'):
        warns.append('Automatic backup timer is not active.')
    elif timer.get('exists') is False:
        warns.append('Automatic backup timer is not installed/found.')
    elif timer.get('exists') is None:
        # unknown - don't fake a warning
        pass

    data['issues'].extend(crits)
    data['issues'].extend(warns)
    if crits:
        data['status'] = 'crit'
    elif warns:
        data['status'] = 'warn'
    elif data['last_backup']:
        data['status'] = 'ok'
    else:
        data['status'] = 'unknown'
    return data

def _read_proc_file(path):
    try:
        with open(path, 'r', encoding='utf-8', errors='ignore') as f:
            return f.read()
    except Exception:
        return ''


def collect_capacity(ctx, snap=None):
    data = {
        'status': 'unknown',
        'issues': [],
        'checks': [],
        'estimate': None,
        'details': {},
    }
    snap = snap or {}
    cpu = snap.get('cpu') or {}
    mem = snap.get('memory') or {}
    db = snap.get('database') or {}
    web = snap.get('website') or {}

    cores = cpu.get('cores') or os.cpu_count() or 1
    load1 = cpu.get('load_1')
    ram_total = (mem.get('ram') or {}).get('total')
    ram_avail = (mem.get('ram') or {}).get('available')
    db_driver = ((db.get('driver')) or (ctx.get('db_driver')) or '').lower()

    # local API latency sample + small bounded local benchmark (read-only)
    api_latency_ms = None
    local_url = 'http://127.0.0.1:3000/api/health'
    t0 = time.time()
    rc, out, err = run(['curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '-m', '5', local_url], timeout=8)
    dt = int((time.time() - t0) * 1000)
    if rc == 0 and out.strip().isdigit():
        code = int(out.strip())
        data['details']['local_api'] = {'url': local_url, 'status_code': code, 'latency_ms': dt}
        if 200 <= code < 500:
            api_latency_ms = dt
    else:
        data['details']['local_api'] = {'url': local_url, 'status_code': None, 'latency_ms': None, 'error': trunc(err or out, 120)}

    # Optional micro-benchmark: only localhost, only if health endpoint is reachable.
    bench = {'ran': False, 'url': local_url, 'requests': 0, 'concurrency': 0, 'ok': 0, 'errors': 0, 'avg_ms': None, 'p95_ms': None, 'rps': None}
    if api_latency_ms is not None:
        try:
            import urllib.request
            from concurrent.futures import ThreadPoolExecutor, as_completed

            total = 24
            conc = 6
            timeout_s = 3.0

            def _one(_i):
                s = time.time()
                try:
                    req = urllib.request.Request(local_url, headers={'User-Agent': 'pishkan-healthcheck/1'})
                    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                        resp.read(256)
                        status = getattr(resp, 'status', 200)
                    return ((time.time() - s) * 1000.0, 200 <= int(status) < 500)
                except Exception:
                    return ((time.time() - s) * 1000.0, False)

            samples = []
            ok_count = 0
            t_start = time.time()
            with ThreadPoolExecutor(max_workers=conc) as ex:
                futs = [ex.submit(_one, i) for i in range(total)]
                for fut in as_completed(futs, timeout=12):
                    ms, ok = fut.result(timeout=timeout_s + 1)
                    samples.append(ms)
                    if ok:
                        ok_count += 1
            elapsed = max(0.001, time.time() - t_start)
            samples.sort()
            p95 = samples[int(0.95 * (len(samples) - 1))] if samples else None
            avg = (sum(samples) / len(samples)) if samples else None
            bench.update({
                'ran': True,
                'requests': total,
                'concurrency': conc,
                'ok': ok_count,
                'errors': total - ok_count,
                'avg_ms': round(avg, 1) if avg is not None else None,
                'p95_ms': round(p95, 1) if p95 is not None else None,
                'rps': round(total / elapsed, 1),
                'elapsed_ms': int(elapsed * 1000),
            })
        except Exception as e:
            bench['error'] = trunc(e, 120)
    data['details']['local_benchmark'] = bench

    # TCP connection counts
    conns = {'established': None, 'time_wait': None, 'listen': None}
    if which('ss'):
        rc, out, _ = run(['ss', '-tanH'], timeout=8)
        if rc == 0:
            est = tw = lis = 0
            for line in out.splitlines():
                parts = line.split()
                if not parts:
                    continue
                st = parts[0]
                if st == 'ESTAB':
                    est += 1
                elif st == 'TIME-WAIT':
                    tw += 1
                elif st == 'LISTEN':
                    lis += 1
            conns = {'established': est, 'time_wait': tw, 'listen': lis}
    data['details']['tcp'] = conns

    # file descriptors / limits
    ulimit_nofile = None
    rc, out, _ = run(['bash', '-lc', 'ulimit -n'], timeout=5)
    if rc == 0 and out.strip().isdigit():
        ulimit_nofile = int(out.strip())
    data['details']['ulimit_nofile'] = ulimit_nofile

    # nginx worker settings (best effort)
    nginx_workers = None
    nginx_worker_connections = None
    if which('nginx'):
        rc, out, err = run(['nginx', '-T'], timeout=10)
        conf = out if rc == 0 else ''
        m = re.search(r'\bworker_processes\s+([^;]+);', conf)
        if m:
            val = m.group(1).strip()
            nginx_workers = cores if val == 'auto' else (int(val) if val.isdigit() else val)
        m = re.search(r'\bworker_connections\s+(\d+);', conf)
        if m:
            nginx_worker_connections = int(m.group(1))
    data['details']['nginx_workers'] = nginx_workers
    data['details']['nginx_worker_connections'] = nginx_worker_connections

    # node/app process memory (rough)
    node_procs = []
    rc, out, _ = run(['bash', '-lc', "ps -eo pid,rss,pcpu,pmem,comm,args --sort=-rss | grep -E 'node|pishkan' | grep -v grep | head -n 8"], timeout=8)
    if rc == 0 and out.strip():
        for line in out.splitlines()[:8]:
            line = line.strip()
            if line:
                node_procs.append(trunc(line, 180))
    data['details']['processes'] = node_procs

    # load per core
    load_per_core = None
    if isinstance(load1, (int, float)) and cores:
        load_per_core = round(float(load1) / max(1, int(cores)), 2)
    data['details']['load_per_core'] = load_per_core

    # rough capacity estimate (conservative)
    # Assumptions: typical small API/web requests, mixed read/write.
    est = {
        'concurrent_active_users': None,
        'concurrent_logins_burst': None,
        'confidence': 'low',
        'notes': [],
    }
    # baseline by DB
    if db_driver == 'postgres':
        base = 80
        est['notes'].append('PostgreSQL backend detected: good for concurrent mixed workloads.')
    elif db_driver == 'sqlite':
        base = 25
        est['notes'].append('SQLite backend detected: safe for moderate load; writes are serialized.')
    else:
        base = 35
        est['notes'].append('Database driver unknown; using conservative estimate.')

    # adjust by RAM/CPU
    if isinstance(ram_total, (int, float)):
        ram_gb = ram_total / (1024**3)
        if ram_gb < 1.5:
            base = min(base, 15)
            est['notes'].append('Low RAM (<1.5 GB) limits safe concurrency.')
        elif ram_gb < 3:
            base = min(base, 40)
            est['notes'].append('Moderate RAM (<3 GB): keep concurrency moderate.')
        elif ram_gb >= 8:
            base = int(base * 1.3)
            est['notes'].append('8GB+ RAM gives better concurrency headroom.')
    if cores <= 1:
        base = min(base, 25)
        est['notes'].append('Single CPU core limits concurrent request handling.')
    elif cores >= 4:
        base = int(base * 1.2)
        est['notes'].append('4+ CPU cores improve request handling capacity.')

    if isinstance(load_per_core, (int, float)) and load_per_core > 1.5:
        base = max(5, int(base * 0.5))
        est['notes'].append('Current load is already high; available headroom is reduced.')
    elif isinstance(load_per_core, (int, float)) and load_per_core > 0.8:
        base = max(8, int(base * 0.75))
        est['notes'].append('Current load is moderate/high.')

    # API latency penalty
    if isinstance(api_latency_ms, int):
        if api_latency_ms > 1500:
            base = max(5, int(base * 0.5))
            est['notes'].append(f'Local API latency is high ({api_latency_ms} ms).')
        elif api_latency_ms > 500:
            base = max(8, int(base * 0.75))
            est['notes'].append(f'Local API latency is moderate ({api_latency_ms} ms).')
        else:
            est['notes'].append(f'Local API latency looks good ({api_latency_ms} ms).')

    # local micro-benchmark signal (bounded, localhost-only)
    bench = (data.get('details') or {}).get('local_benchmark') or {}
    if bench.get('ran'):
        if bench.get('errors'):
            est['notes'].append(f"Local micro-benchmark: {bench.get('ok')}/{bench.get('requests')} ok, {bench.get('errors')} errors, avg {bench.get('avg_ms')}ms, p95 {bench.get('p95_ms')}ms, ~{bench.get('rps')} req/s.")
        else:
            est['notes'].append(f"Local micro-benchmark: {bench.get('requests')} reqs, concurrency {bench.get('concurrency')}, avg {bench.get('avg_ms')}ms, p95 {bench.get('p95_ms')}ms, ~{bench.get('rps')} req/s.")
        # If benchmark shows poor latency/throughput, reduce estimate a bit.
        p95 = bench.get('p95_ms')
        if isinstance(p95, (int, float)) and p95 > 1500:
            base = max(5, int(base * 0.6))
        elif isinstance(p95, (int, float)) and p95 > 700:
            base = max(8, int(base * 0.8))

    # connection/file descriptor hints
    if isinstance(nginx_worker_connections, int) and nginx_worker_connections < 512:
        est['notes'].append(f'nginx worker_connections is low ({nginx_worker_connections}).')
    if isinstance(ulimit_nofile, int) and ulimit_nofile < 1024:
        est['notes'].append(f'Low file descriptor limit ({ulimit_nofile}).')

    est['concurrent_active_users'] = max(5, int(base))
    est['concurrent_logins_burst'] = max(3, min(30, int(base // 2)))
    est['confidence'] = 'medium' if db_driver in ('postgres', 'sqlite') else 'low'
    est['disclaimer'] = 'Rough estimate for mixed panel/API usage (not a load-test result). Real capacity depends on request type, DB queries, network, and external services.'
    data['estimate'] = est

    # checks for status
    warns = []
    crits = []
    if isinstance(load_per_core, (int, float)) and load_per_core >= 2.0:
        crits.append(f'High CPU load per core ({load_per_core}).')
    elif isinstance(load_per_core, (int, float)) and load_per_core >= 1.0:
        warns.append(f'Elevated CPU load per core ({load_per_core}).')
    if isinstance(api_latency_ms, int) and api_latency_ms > 1500:
        warns.append(f'Local API health latency is slow ({api_latency_ms} ms).')
    if db_driver == 'sqlite':
        warns.append('SQLite is active: acceptable for moderate load, but heavy concurrent writes can queue.')
    if isinstance(ulimit_nofile, int) and ulimit_nofile < 1024:
        warns.append(f'Low file descriptor limit ({ulimit_nofile}).')
    if isinstance(conns.get('time_wait'), int) and conns['time_wait'] > 5000:
        warns.append(f'High TIME_WAIT socket count ({conns["time_wait"]}).')

    data['issues'] = crits + warns
    if crits:
        data['status'] = 'crit'
    elif warns:
        data['status'] = 'warn'
    else:
        data['status'] = 'ok'

    # human checks list
    data['checks'] = [
        {'name': 'CPU cores', 'value': cores, 'status': 'ok'},
        {'name': 'Load per core', 'value': load_per_core, 'status': 'crit' if isinstance(load_per_core,(int,float)) and load_per_core>=2 else 'warn' if isinstance(load_per_core,(int,float)) and load_per_core>=1 else 'ok' if load_per_core is not None else 'unknown'},
        {'name': 'RAM total', 'value': fmt_bytes(ram_total) if ram_total else 'unknown', 'status': 'warn' if isinstance(ram_total,(int,float)) and ram_total < 1.5*1024**3 else 'ok' if ram_total else 'unknown'},
        {'name': 'DB driver', 'value': db_driver or 'unknown', 'status': 'warn' if db_driver == 'sqlite' else 'ok' if db_driver == 'postgres' else 'unknown'},
        {'name': 'Local API latency', 'value': (f"{api_latency_ms} ms" if isinstance(api_latency_ms,int) else 'unknown'), 'status': 'warn' if isinstance(api_latency_ms,int) and api_latency_ms>1500 else 'ok' if isinstance(api_latency_ms,int) else 'unknown'},
        {'name': 'TCP established', 'value': conns.get('established'), 'status': 'ok' if conns.get('established') is not None else 'unknown'},
        {'name': 'Nginx worker_connections', 'value': nginx_worker_connections, 'status': 'warn' if isinstance(nginx_worker_connections,int) and nginx_worker_connections < 512 else 'ok' if nginx_worker_connections else 'unknown'},
        {'name': 'File descriptor limit', 'value': ulimit_nofile, 'status': 'warn' if isinstance(ulimit_nofile,int) and ulimit_nofile < 1024 else 'ok' if ulimit_nofile else 'unknown'},
    ]
    bench = (data.get('details') or {}).get('local_benchmark') or {}
    if bench.get('ran'):
        data['checks'].append({'name': 'Local benchmark (localhost)', 'value': f"{bench.get('ok')}/{bench.get('requests')} ok, avg {bench.get('avg_ms')}ms, p95 {bench.get('p95_ms')}ms, ~{bench.get('rps')} req/s", 'status': 'warn' if bench.get('errors') or (isinstance(bench.get('p95_ms'), (int,float)) and bench['p95_ms'] > 1500) else 'ok'})
    return data


def render_capacity(cap):
    section_header('11) Performance / Capacity (Read-only analysis)', cap.get('status', 'unknown'))
    est = cap.get('estimate') or {}
    if est.get('concurrent_active_users') is not None:
        kv('Estimated safe concurrent active users (rough)', c(str(est['concurrent_active_users']), CYAN + BOLD))
        kv('Estimated safe concurrent login burst (rough)', c(str(est.get('concurrent_logins_burst')), CYAN))
        kv('Confidence', est.get('confidence', 'low'))
    for chk in cap.get('checks') or []:
        kv(chk['name'], chk.get('value'), chk.get('status'))
    details = cap.get('details') or {}
    tcp = details.get('tcp') or {}
    if tcp:
        kv('TCP sockets', f"established={tcp.get('established')} time_wait={tcp.get('time_wait')} listen={tcp.get('listen')}")
    bench = details.get('local_benchmark') or {}
    if bench.get('ran'):
        kv('Local micro-benchmark (localhost, read-only)', f"{bench.get('ok')}/{bench.get('requests')} ok, concurrency={bench.get('concurrency')}, avg={bench.get('avg_ms')}ms, p95={bench.get('p95_ms')}ms, ~{bench.get('rps')} req/s")
    elif bench.get('error'):
        kv('Local micro-benchmark', f"skipped/error: {bench.get('error')}", 'warn')
    procs = details.get('processes') or []
    if procs:
        print('  Top processes (node/pishkan):')
        for p in procs[:5]:
            print(f"    - {p}")
    notes = est.get('notes') or []
    if notes:
        print('  Notes:')
        for n in notes:
            print(f"    - {n}")
    if est.get('disclaimer'):
        print(c(f"  Disclaimer: {est['disclaimer']}", DIM))
    for issue in cap.get('issues') or []:
        print(f"  {c('!', YELLOW)} {issue}")


# ------------------------------- scoring -----------------------------------

def _score_from_status(status, max_points):
    s = (status or 'unknown').lower()
    if s == 'ok':
        return max_points
    if s == 'warn':
        return int(round(max_points * 0.6))
    if s == 'crit':
        return int(round(max_points * 0.15))
    return None  # unknown/na


def compute_score(snapshot):
    sections = []
    def add(key, title, status, max_points, reason='', details=None, na=False):
        if na:
            earned = None
            st = 'na'
        else:
            st = status or 'unknown'
            earned = _score_from_status(st, max_points)
        sections.append({
            'key': key,
            'title': title,
            'status': st,
            'earned': earned,
            'max': max_points,
            'reason': reason,
            'details': details or [],
        })

    cpu = snapshot['cpu']
    add('cpu', 'CPU', cpu['status'], 10, '; '.join(cpu.get('issues') or []) or 'CPU usage and load are within acceptable range.')

    mem = snapshot['memory']
    add('memory', 'RAM / Swap', mem['status'], 10, '; '.join(mem.get('issues') or []) or 'Memory usage is within acceptable range.')

    disk = snapshot['disk']
    add('disk', 'Disk', disk['status'], 10, '; '.join(disk.get('issues') or []) or 'Disk space is sufficient.')

    net = snapshot['network']
    add('network', 'Network', net['status'], 5, '; '.join(net.get('issues') or []) or 'Network and addressing are available.')

    db = snapshot['database']
    add('database', 'Database (PostgreSQL)', db['status'], 15, '; '.join(db.get('issues') or []) or ((db.get('connection') or {}).get('detail') or 'Database connection is healthy.'))

    web = snapshot['website']
    add('website', 'Website / API / Nginx / SSL / DNS', web['status'], 20, '; '.join(web.get('issues') or []) or 'Website, API, and web layer are healthy.')

    svc = snapshot['services']
    add('services', 'Services (systemd/docker)', svc['status'], 10, '; '.join(svc.get('issues') or []) or 'Core services are active.')

    email = snapshot['email']
    email_na = (not email.get('configured')) and email.get('status') == 'unknown'
    add('email', 'Email (SMTP/IMAP/Webmail)', email['status'], 10,
        '; '.join(email.get('issues') or []) or ('Email service is not configured.' if email_na else 'Email service is healthy.'),
        na=email_na)

    bkp = snapshot['backup']
    add('backup', 'Backup', bkp['status'], 10, '; '.join(bkp.get('issues') or []) or 'Recent backup and timer are healthy.')

    cap = snapshot.get('capacity') or {}
    cap_reason = '; '.join(cap.get('issues') or [])
    est = cap.get('estimate') or {}
    if not cap_reason and est.get('concurrent_active_users'):
        cap_reason = f"Estimated safe concurrent active users: ~{est.get('concurrent_active_users')} (rough)."
    add('capacity', 'Performance / Capacity', cap.get('status', 'unknown'), 10, cap_reason or 'Capacity signals look acceptable.')

    checkable = [s for s in sections if s['earned'] is not None]
    total_max = sum(s['max'] for s in checkable)
    total_earned = sum(s['earned'] for s in checkable)
    overall_percent = round((total_earned / total_max) * 100) if total_max > 0 else None

    if overall_percent is None:
        overall_status = 'unknown'
    elif overall_percent >= 90:
        overall_status = 'ok'
    elif overall_percent >= 70:
        overall_status = 'warn'
    else:
        overall_status = 'crit'

    # collect main issues
    main_issues = []
    for s in sections:
        if s['status'] in ('warn', 'crit'):
            main_issues.append({'section': s['title'], 'status': s['status'], 'reason': s['reason']})

    return {
        'sections': sections,
        'total_earned': total_earned,
        'total_max': total_max,
        'overall_percent': overall_percent,
        'overall_status': overall_status,
        'main_issues': main_issues,
        'unknown_sections': [s['title'] for s in sections if s['status'] in ('unknown', 'na')],
    }

# ------------------------------- rendering ---------------------------------

def section_header(title, status, score=None, max_score=None):
    sc = f" {DIM}({score}/{max_score}){RESET}" if score is not None and max_score is not None else ""
    print(f"\n{BOLD}{title}{RESET} {badge(status)}{sc}")
    print(c('-' * 72, GRAY))


def kv(key, value, status=None, indent='  '):
    mark = badge(status) + ' ' if status else ''
    print(f"{indent}{mark}{key}: {value}")


def render_cpu(cpu):
    section_header('1) CPU / Load', cpu['status'])
    cores = cpu.get('cores')
    usage = cpu.get('usage_percent')
    l1, l5, l15 = cpu.get('load1'), cpu.get('load5'), cpu.get('load15')
    kv('Cores', cores if cores is not None else 'unknown')
    if usage is not None:
        ucol = GREEN if usage < 75 else YELLOW if usage < 90 else RED
        kv('CPU Usage', f"{bar(usage)} {c(fmt_pct(usage), ucol)}")
    else:
        kv('CPU Usage', 'unknown (sampling failed)', 'unknown')
    if l1 is not None:
        load_str = f"{l1:.2f} (1m) / {l5:.2f} (5m) / {l15:.2f} (15m)" if l5 is not None and l15 is not None else f"{l1:.2f}"
        kv('Load Average', load_str)
    else:
        kv('Load Average', 'unknown', 'unknown')
    for issue in cpu.get('issues', []):
        kv('Warning', issue, 'warn')


def render_memory(mem):
    section_header('2) RAM / Swap', mem['status'])
    rt = mem.get('ram_total')
    ru = mem.get('ram_used')
    rp = mem.get('ram_percent')
    if rt is not None and ru is not None and rp is not None:
        col = GREEN if rp < 85 else YELLOW if rp < 95 else RED
        kv('RAM', f"{bar(rp)} {c(fmt_pct(rp), col)}  ({fmt_bytes(ru)} / {fmt_bytes(rt)})")
    else:
        kv('RAM', 'unknown', 'unknown')

    st = mem.get('swap_total')
    su = mem.get('swap_used')
    sp = mem.get('swap_percent')
    if st is not None:
        if st == 0:
            kv('Swap', 'disabled/not configured (0)', 'warn' if (rp or 0) >= 85 else 'ok')
        else:
            col = GREEN if (sp or 0) < 60 else YELLOW if (sp or 0) < 80 else RED
            kv('Swap', f"{bar(sp or 0)} {c(fmt_pct(sp or 0), col)}  ({fmt_bytes(su)} / {fmt_bytes(st)})")
    else:
        kv('Swap', 'unknown', 'unknown')
    for issue in mem.get('issues', []):
        kv('Warning', issue, 'warn')


def render_disk(disk):
    section_header('3) Disk / Partitions', disk['status'])
    parts = disk.get('partitions', [])
    if not parts:
        kv('Partitions', 'No partition information available.', 'unknown')
        return
    print(f"  {'Mount':<20} {'Use%':>7}  {'Used/Total':<23} {'Free':<10}  Status")
    print(f"  {'-'*20} {'-'*7}  {'-'*23} {'-'*10}  ------")
    for p in parts:
        pct = p.get('percent')
        st = 'ok'
        if pct is not None:
            if pct >= 95: st = 'crit'
            elif pct >= 85: st = 'warn'
        else:
            st = 'unknown'
        pct_s = f"{pct:.1f}%" if pct is not None else '?'
        used_total = f"{fmt_bytes(p.get('used'))} / {fmt_bytes(p.get('total'))}"
        free = fmt_bytes(p.get('available'))
        mount = trunc(p.get('mount', '?'), 20)
        print(f"  {mount:<20} {pct_s:>7}  {used_total:<23} {free:<10}  {badge(st)}")
    for issue in disk.get('issues', []):
        kv('Warning', issue, 'warn')


def render_network(net):
    section_header('4) Network', net['status'])
    kv('Hostname', net.get('hostname') or 'unknown')
    ips = net.get('ips') or []
    kv('IP', ', '.join(ips) if ips else (net.get('primary_ip') or 'unknown'))
    kv('Default Route', net.get('default_route') or 'unknown')
    rx = net.get('rx_bytes')
    tx = net.get('tx_bytes')
    if rx is not None and tx is not None:
        kv('Traffic (since boot, all interfaces)', f"RX {fmt_bytes(rx)} / TX {fmt_bytes(tx)}")
    else:
        kv('Traffic', 'unknown (network stats unavailable)', 'unknown')
    if net.get('dns_ok') is True:
        kv('DNS', 'Resolvable (github.com)', 'ok')
    elif net.get('dns_ok') is False:
        kv('DNS', 'Resolution failed (github.com)', 'warn')
    else:
        kv('DNS', 'unknown', 'unknown')
    if net.get('internet_ok') is True:
        kv('Internet (ICMP)', 'Reachable (1.1.1.1 OK)', 'ok')
    elif net.get('internet_ok') is False:
        kv('Internet (ICMP)', 'No response from 1.1.1.1 (ICMP may be blocked)', 'warn')
    else:
        kv('Internet', 'unknown', 'unknown')
    for issue in net.get('issues', []):
        kv('Warning', issue, 'warn')


def render_system(sysinfo):
    section_header('5) Uptime / Processes', sysinfo['status'])
    kv('Uptime', sysinfo.get('uptime_human') or 'unknown')
    top_cpu = sysinfo.get('top_cpu') or []
    top_mem = sysinfo.get('top_mem') or []
    if top_cpu:
        print(f"  {BOLD}Top CPU processes:{RESET}")
        print(f"  {'PID':>7} {'CPU%':>7} {'MEM%':>7}  COMMAND")
        for p in top_cpu[:5]:
            print(f"  {str(p['pid']):>7} {str(p['cpu']):>7} {str(p['mem']):>7}  {p['cmd']}")
    if top_mem:
        print(f"  {BOLD}Top RAM processes:{RESET}")
        print(f"  {'PID':>7} {'MEM%':>7} {'CPU%':>7}  COMMAND")
        for p in top_mem[:5]:
            print(f"  {str(p['pid']):>7} {str(p['mem']):>7} {str(p['cpu']):>7}  {p['cmd']}")
    if not top_cpu and not top_mem:
        kv('Processes', 'Process information is not available.', 'unknown')


def render_database(db):
    section_header('6) Database (PostgreSQL)', db['status'])
    svc = db.get('service') or {}
    if svc:
        state = svc.get('state', 'unknown')
        if svc.get('active'):
            st = 'ok'
        elif state in ('unknown', ''):
            st = 'unknown'
        else:
            st = 'crit'
        kv('Service', f"{svc.get('name', 'postgresql')}: {state}", st)
    else:
        kv('Service', 'unknown', 'unknown')
    conn = db.get('connection') or {}
    if conn.get('ok') is True:
        kv('Real connection', conn.get('detail', 'OK'), 'ok')
    elif conn.get('ok') is False:
        kv('Real connection', conn.get('detail', 'FAILED'), 'crit')
    else:
        kv('Real connection', conn.get('detail', 'unknown'), 'unknown')
    if db.get('version'):
        kv('Version', db['version'])
    for issue in db.get('issues', []):
        kv('Warning', issue, 'warn')


def render_website(web):
    section_header('7) Website / API / Nginx / DNS / SSL', web['status'])
    api = web.get('api_local') or {}
    api_st = 'ok' if api.get('ok') is True else ('crit' if api.get('ok') is False else 'unknown')
    kv('Local API', api.get('detail', 'unknown'), api_st)

    nginx = web.get('nginx') or {}
    if nginx.get('state') == 'not-installed':
        kv('Nginx service', 'not installed / not found', 'unknown')
    else:
        kv('Nginx service', nginx.get('state', 'unknown'), 'ok' if nginx.get('active') else 'crit')

    ncfg = web.get('nginx_config') or {}
    ncfg_st = 'ok' if ncfg.get('ok') is True else ('crit' if ncfg.get('ok') is False else 'unknown')
    kv('Nginx config', ncfg.get('detail', 'unknown'), ncfg_st)

    dns = web.get('dns') or {}
    dns_st = 'ok' if dns.get('ok') is True else ('warn' if dns.get('ok') is False else 'unknown')
    kv('DNS', dns.get('detail', 'unknown'), dns_st)

    pub_site = web.get('public_site') or {}
    if pub_site.get('status_code'):
        kv('Public site', f"{pub_site.get('url')} -> HTTP {pub_site.get('status_code')}", 'ok' if pub_site.get('ok') else 'warn')
    else:
        kv('Public site', pub_site.get('detail', 'unknown'), 'unknown')

    pub_api = web.get('public_api') or {}
    if pub_api.get('status_code'):
        kv('Public API', f"{pub_api.get('url')} -> HTTP {pub_api.get('status_code')}", 'ok' if pub_api.get('ok') else 'warn')
    else:
        kv('Public API', pub_api.get('detail', 'unknown'), 'unknown')

    ssl = web.get('ssl') or {}
    ssl_st = 'ok' if ssl.get('ok') is True else ('warn' if ssl.get('ok') is False else 'unknown')
    kv('SSL/TLS', ssl.get('detail', 'unknown'), ssl_st)

    for issue in web.get('issues', []):
        kv('Warning', issue, 'warn')


def render_services(services):
    section_header('8) Services / Docker', services['status'])
    items = services.get('items', [])
    if items:
        print(f"  {'Service':<28} {'Type':<8} {'State':<12} {'Enabled':<10} Status")
        print(f"  {'-'*28} {'-'*8} {'-'*12} {'-'*10} ------")
        for it in items:
            name = trunc(it.get('name', ''), 28)
            typ = it.get('type', '')
            state = trunc(it.get('state', 'unknown'), 12)
            enabled = it.get('enabled')
            en = 'yes' if enabled is True else ('no' if enabled is False else '?')
            if it.get('state') == 'unknown':
                st = 'unknown'
            elif it.get('active'):
                st = 'ok'
            elif it.get('load') == 'not-found':
                st = 'warn'
            else:
                st = 'warn' if typ == 'timer' else 'crit'
            print(f"  {name:<28} {typ:<8} {state:<12} {en:<10} {badge(st)}")
    docker = services.get('docker') or {}
    if docker.get('installed'):
        kv('Docker', f"{docker.get('state')} ({len(docker.get('containers') or [])} container)", 'ok' if docker.get('active') else 'warn')
        for ctn in (docker.get('containers') or [])[:10]:
            st = 'ok' if ctn.get('state') == 'running' else 'warn'
            kv(f"  - {ctn.get('name')}", ctn.get('status', ''), st)
    else:
        kv('Docker', 'not installed (normal if not required)', 'unknown')
    for issue in services.get('issues', []):
        kv('Warning', issue, 'warn')


def render_email(email):
    section_header('9) Email / SMTP / IMAP / Webmail', email['status'])
    cfg = email.get('mail_env') or {}
    if not email.get('configured'):
        kv('Status', 'Organizational email is not configured/enabled.', 'unknown')
        return
    kv('mail.env', f"{cfg.get('path')} ({'exists' if cfg.get('exists') else 'missing'})")
    kv('Mail domain', cfg.get('domain') or 'unknown')
    for ctn in email.get('containers', []):
        if not ctn.get('exists'):
            kv(ctn['name'], 'not-found', 'crit')
        else:
            st = 'ok' if ctn.get('running') and ctn.get('health') != 'unhealthy' else ('warn' if ctn.get('running') else 'crit')
            detail = f"state={ctn.get('state')} health={ctn.get('health')}"
            kv(ctn['name'], detail, st)
    ports = email.get('ports') or {}
    for label, val in ports.items():
        kv(f'Port {label}', 'open/responding' if val else 'closed/unreachable', 'ok' if val else 'warn')
    wm = email.get('webmail') or {}
    if wm:
        kv('Webmail HTTP', f"HTTP {wm.get('status_code', '?')}", 'ok' if wm.get('ok') else 'warn')
    for issue in email.get('issues', []):
        kv('Warning', issue, 'warn')


def render_backup(bkp):
    section_header('10) Backup', bkp['status'])
    kv('Backup path', bkp.get('backup_dir') or 'unknown')
    last = bkp.get('last_backup')
    if last:
        age = last.get('age_hours')
        age_s = f"{age:.1f} hours ago" if age is not None else 'unknown'
        st = 'ok'
        if age is not None and age > 48:
            st = 'crit'
        elif age is not None and age > 26:
            st = 'warn'
        kv('Last backup', f"{last.get('name')} ({fmt_bytes(last.get('size'))}, {age_s})", st)
    else:
        kv('Last backup', 'not found', 'warn')
    kv('Backup files', str(bkp.get('count', 0)))
    timer = bkp.get('timer') or {}
    svc = bkp.get('service') or {}
    if timer:
        if timer.get('active'):
            st = 'ok'
        elif timer.get('exists') is True:
            st = 'warn'
        elif timer.get('exists') is False:
            st = 'warn'
        else:
            st = 'unknown'
        label = timer.get('state', 'unknown')
        if timer.get('exists') is False:
            label = f"{label} (not-found)"
        kv('Backup timer', f"{label}", st)
    if svc:
        svc_state = svc.get('state', 'unknown')
        if svc.get('exists') is False:
            svc_state = f"{svc_state} (not-found)"
        kv('Backup service', f"{svc_state}")
    for issue in bkp.get('issues', []):
        kv('Warning', issue, 'warn')

def render_score(score):
    print(f"\n{BOLD}═══════════════════════════════════════════════════════════════════════{RESET}")
    print(f"{BOLD}  SERVER HEALTH SCORE{RESET}")
    print(f"{BOLD}═══════════════════════════════════════════════════════════════════════{RESET}")
    overall = score.get('overall_percent')
    status = score.get('overall_status', 'unknown')
    if overall is None:
        print(f"  Overall: {badge('unknown')}  Score cannot be calculated (insufficient data).")
    else:
        col = GREEN if overall >= 90 else YELLOW if overall >= 70 else RED
        print(f"  Overall: {badge(status)}  {c(str(overall) + ' / 100', col + BOLD)}")
        print(f"  {bar(overall, 40)} {overall}%")
        print(f"  {DIM}Calculated from {score.get('total_earned')}/{score.get('total_max')} points across checkable sections.{RESET}")

    print(f"\n  {'Section':<34} {'Score':>10}  {'Status':<10} Reason")
    print(f"  {'-'*34} {'-'*10}  {'-'*10} {'-'*30}")
    for s in score.get('sections', []):
        title = trunc(s['title'], 34)
        if s['earned'] is None:
            sc = f"-/{s['max']}"
        else:
            sc = f"{s['earned']}/{s['max']}"
        st = s['status']
        reason = trunc(s.get('reason') or '', 60)
        print(f"  {title:<34} {sc:>10}  {status_label(st):<10} {reason}")

    issues = score.get('main_issues') or []
    if issues:
        print(f"\n  {BOLD}Main issues/warnings:{RESET}")
        for i, issue in enumerate(issues, 1):
            print(f"   {i}. {badge(issue['status'])} {issue['section']}: {issue['reason']}")
    else:
        print(f"\n  {c('No critical/warning issues detected.', GREEN)}")

    unknowns = score.get('unknown_sections') or []
    if unknowns:
        print(f"\n  {DIM}Unknown/non-evaluable sections (not included in score): {', '.join(unknowns)}{RESET}")

    print()
    print(c('  Note: This score is based only on checks that could be executed on this system.', DIM))
    print(c('  Unknown means "not determined", not healthy/broken.', DIM))


def snapshot(ctx):
    snap = {
        'timestamp': now_iso(),
        'context': {
            'hostname': socket.gethostname(),
            'domain': ctx.get('domain'),
            'app_url': ctx.get('app_url'),
            'service_name': ctx.get('service_name'),
            'app_version': ctx.get('app_version'),
            'release_name': ctx.get('release_name'),
            'release_commit': ctx.get('release_commit'),
        },
        'cpu': collect_cpu(),
        'memory': collect_memory(),
        'disk': collect_disks(),
        'network': collect_network(),
        'system': collect_system(),
        'database': collect_database(ctx),
        'website': collect_website(ctx),
        'services': collect_services(ctx),
        'email': collect_email(ctx),
        'backup': collect_backup(ctx),
    }
    snap['capacity'] = collect_capacity(ctx, snap)
    return snap

def render_dashboard(snap, score):
    print(c('╔══════════════════════════════════════════════════════════════════════╗', CYAN))
    print(c('║           PISHKAN SERVER STATUS & HEALTH DASHBOARD                  ║', CYAN))
    print(c('╚══════════════════════════════════════════════════════════════════════╝', CYAN))
    ctx = snap.get('context', {})
    print(f"  Report time: {snap.get('timestamp')}")
    print(f"  Hostname: {ctx.get('hostname') or '---'} | Domain: {ctx.get('domain') or '---'} | Service: {ctx.get('service_name') or '---'}")
    version = ctx.get('app_version') or '---'
    release = ctx.get('release_name') or '---'
    commit = ctx.get('release_commit') or '---'
    print(f"  Version: {version} | Release: {release} | Commit: {commit}")
    render_cpu(snap['cpu'])
    render_memory(snap['memory'])
    render_disk(snap['disk'])
    render_network(snap['network'])
    render_system(snap['system'])
    render_database(snap['database'])
    render_website(snap['website'])
    render_services(snap['services'])
    render_email(snap['email'])
    render_backup(snap['backup'])
    if snap.get('capacity'):
        render_capacity(snap['capacity'])
    render_score(score)


def print_json(snap, score):
    out = dict(snap)
    out['score'] = score
    print(json.dumps(out, ensure_ascii=False, indent=2))


# ------------------------------- repair ------------------------------------

class ActionLog:
    def __init__(self):
        self.items = []

    def add(self, issue, severity, cause, action, result, detail='', restarted=None, freed_bytes=0):
        self.items.append({
            'issue': issue,
            'severity': severity,   # safe/sensitive/dangerous/info
            'cause': cause,
            'action': action,
            'result': result,       # fixed/skipped/failed/manual/ok
            'detail': detail,
            'restarted': restarted or [],
            'freed_bytes': freed_bytes,
        })

    def summary(self):
        fixed = [i for i in self.items if i['result'] == 'fixed']
        failed = [i for i in self.items if i['result'] == 'failed']
        skipped = [i for i in self.items if i['result'] in ('skipped', 'manual')]
        # Count actionable/detected issues (exclude pure OK and informational no-op skips)
        issue_items = [i for i in self.items if not (
            i.get('result') == 'ok'
            or (i.get('result') == 'skipped' and i.get('severity') == 'info')
        )]
        restarts = []
        freed = 0
        for i in self.items:
            for s in i.get('restarted') or []:
                if s not in restarts:
                    restarts.append(s)
            freed += int(i.get('freed_bytes') or 0)
        return {
            'found': len(issue_items),
            'checked': len(self.items),
            'fixed': len(fixed),
            'failed': len(failed),
            'skipped': len(skipped),
            'restarts': restarts,
            'freed_bytes': freed,
        }


def confirm(prompt):
    # Explicit confirmation for dangerous actions
    if not sys.stdin.isatty():
        return False
    try:
        ans = input(prompt + ' [yes/NO]: ').strip()
    except EOFError:
        return False
    return ans.lower() in ('yes', 'y')


def disk_usage_bytes(path):
    total = 0
    if not path or not os.path.exists(path):
        return 0
    if os.path.isfile(path):
        try:
            return os.path.getsize(path)
        except Exception:
            return 0
    for root, dirs, files in os.walk(path, topdown=True, onerror=lambda e: None):
        for name in files:
            p = os.path.join(root, name)
            try:
                if os.path.islink(p):
                    continue
                total += os.path.getsize(p)
            except Exception:
                pass
    return total


def safe_delete_file(path, ctx_protected):
    real = os.path.realpath(path)
    for p in ctx_protected:
        if not p:
            continue
        pr = os.path.realpath(p)
        if real == pr or real.startswith(pr + os.sep):
            # allow deleting inside /tmp, /var/tmp, caches explicitly passed
            pass
    try:
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path)
        else:
            os.remove(path)
        return True, ''
    except Exception as e:
        return False, str(e)


def cleanup_safe_paths(ctx, log: ActionLog, dry_run=False, disk_pressure=False):
    """Clean only clearly safe/rebuildable files. Never touch DB data, uploads, mail data, backups."""
    protected = [
        ctx.get('backup_dir', '/var/backups/pishkan'),
        ctx.get('upload_dir', '/var/lib/pishkan/uploads'),
        os.path.join(ctx.get('mail_root', '/opt/pishkan/mail'), 'data'),
        os.path.join(ctx.get('mail_root', '/opt/pishkan/mail'), 'webmail-db'),
        '/var/lib/postgresql',
        '/var/lib/docker/volumes',
    ]

    candidates = []

    # APT cache (rebuildable) - only when disk pressure or cache is clearly large
    apt_cache = '/var/cache/apt/archives'
    if os.path.isdir(apt_cache):
        apt_size = disk_usage_bytes(apt_cache)
        if disk_pressure or apt_size >= 100 * 1024 * 1024:
            candidates.append({
                'label': 'APT package cache',
                'paths': [apt_cache],
                'kind': 'apt',
                'severity': 'safe',
                'reason': f'APT package cache is rebuildable ({fmt_bytes(apt_size)}).',
            })

    # /tmp old pishkan/installer temp files only (not all /tmp blindly)
    tmp_candidates = []
    for base in ['/tmp', '/var/tmp']:
        if not os.path.isdir(base):
            continue
        try:
            for name in os.listdir(base):
                p = os.path.join(base, name)
                # only clean obvious pishkan/pgpass/temp files older than 1 day
                lname = name.lower()
                if lname.startswith('pishkan-') or lname.startswith('pgpass') or lname.startswith('tmp') and ('pishkan' in lname):
                    try:
                        st = os.stat(p)
                        age_hours = (time.time() - st.st_mtime) / 3600
                        if age_hours >= 24:
                            tmp_candidates.append(p)
                    except Exception:
                        pass
        except Exception:
            pass
    if tmp_candidates:
        candidates.append({
            'label': 'Temporary Pishkan files (/tmp,/var/tmp)',
            'paths': tmp_candidates,
            'kind': 'files',
            'severity': 'safe',
            'reason': 'Old Pishkan temp files are safe to remove (not business data).',
        })

    # journald vacuum (safe, keeps recent logs) - only if journalctl exists
    # handled separately

    # Old rotated logs beyond policy in /var/log/pishkan (safety net; logrotate/timer should handle)
    log_dir = ctx.get('log_dir', '/var/log/pishkan')
    old_logs = []
    if os.path.isdir(log_dir):
        cutoff = time.time() - (8 * 24 * 3600)  # older than 8 days (policy is 7)
        try:
            for name in os.listdir(log_dir):
                p = os.path.join(log_dir, name)
                if not os.path.isfile(p):
                    continue
                if re.match(r'^api-\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$', name) or re.match(r'.*\.((1|2|3|4|5|6|7|8|9)\d*)(\.gz)?$', name):
                    try:
                        st = os.stat(p)
                        if st.st_mtime < cutoff:
                            old_logs.append(p)
                    except Exception:
                        pass
        except Exception:
            pass
    if old_logs:
        candidates.append({
            'label': 'Old rotated Pishkan logs (>8 days)',
            'paths': old_logs,
            'kind': 'files',
            'severity': 'safe',
            'reason': 'Logs older than retention policy (safety net against uncontrolled growth).',
        })

    # npm cache for root? skip - may be used; not clearly safe.
    # docker prune is dangerous-ish (can remove unused images users expect) => NOT auto.

    total_freed = 0
    for c in candidates:
        if c['kind'] == 'apt':
            if not is_root():
                log.add(c['label'], c['severity'], 'APT cache is using space and can be cleaned.', 'Clean APT cache', 'skipped', 'Root access is required to clean APT cache.')
                continue
            if not which('apt-get'):
                log.add(c['label'], c['severity'], 'APT cache.', 'Clean APT cache', 'skipped', 'apt-get is not available.')
                continue
            before = disk_usage_bytes('/var/cache/apt/archives')
            if dry_run:
                log.add(c['label'], c['severity'], 'APT cache is rebuildable.', 'apt-get clean', 'skipped', f'dry-run: about {fmt_bytes(before)} can be freed.')
                continue
            rc, out, err = run(['apt-get', 'clean'], timeout=120)
            after = disk_usage_bytes('/var/cache/apt/archives')
            freed = max(0, before - after)
            total_freed += freed
            if rc == 0:
                log.add(c['label'], c['severity'], 'APT cache is rebuildable.', 'apt-get clean', 'fixed', f'APT cache cleaned ({fmt_bytes(freed)} freed).', freed_bytes=freed)
            else:
                log.add(c['label'], c['severity'], 'APT cache.', 'apt-get clean', 'failed', trunc(err or out, 160))
        elif c['kind'] == 'files':
            before = sum(disk_usage_bytes(p) for p in c['paths'])
            if dry_run:
                log.add(c['label'], c['severity'], c['reason'], f'delete {len(c["paths"])} file(s)', 'skipped', f'dry-run: about {fmt_bytes(before)} can be freed.')
                continue
            freed = 0
            errors = []
            deleted = 0
            for p in c['paths']:
                # protect critical dirs
                rp = os.path.realpath(p)
                if any(rp == os.path.realpath(x) or rp.startswith(os.path.realpath(x) + os.sep) for x in protected):
                    continue
                b = disk_usage_bytes(p)
                ok, err = safe_delete_file(p, protected)
                if ok:
                    deleted += 1
                    freed += b
                else:
                    errors.append(f'{os.path.basename(p)}: {err}')
            total_freed += freed
            if errors and deleted == 0:
                log.add(c['label'], c['severity'], c['reason'], f'delete old temp/log files ({len(c["paths"])})', 'failed', trunc('; '.join(errors[:3]), 200))
            elif errors:
                log.add(c['label'], c['severity'], c['reason'], f'delete old temp/log files', 'fixed', f'{deleted} item(s) removed ({fmt_bytes(freed)} freed); some errors: {trunc("; ".join(errors[:2]), 160)}', freed_bytes=freed)
            else:
                log.add(c['label'], c['severity'], c['reason'], f'delete old temp/log files', 'fixed', f'{deleted} item(s) removed ({fmt_bytes(freed)} freed).', freed_bytes=freed)

    # journald vacuum (safe) only when disk pressure is present or journal is large
    if which('journalctl'):
        rc, out, _ = run(['journalctl', '--disk-usage'], timeout=20)
        journal_bytes = None
        if rc == 0:
            m = re.search(r'([0-9.]+)\s*([KMGTP]?B)', out or '', re.IGNORECASE)
            if m:
                num = safe_float(m.group(1), 0)
                unit = m.group(2).upper()
                mult = {'B':1,'KB':1024,'MB':1024**2,'GB':1024**3,'TB':1024**4}.get(unit, 1)
                journal_bytes = int(num * mult)
        should_vacuum = disk_pressure or (journal_bytes is not None and journal_bytes >= 200 * 1024 * 1024)
        if should_vacuum:
            if is_root():
                if not dry_run:
                    rc2, _, err2 = run(['journalctl', '--vacuum-time=7d', '--vacuum-size=500M'], timeout=60)
                    if rc2 == 0:
                        log.add('journald vacuum', 'safe', f'systemd journal is large/disk pressure detected (usage: {trunc(out, 80)}).', 'journalctl --vacuum-time=7d --vacuum-size=500M', 'fixed', f'journald vacuum completed (before: {trunc(out, 80)}).')
                    else:
                        log.add('journald vacuum', 'safe', 'systemd journal.', 'journalctl --vacuum-time=7d --vacuum-size=500M', 'failed', trunc(err2, 160))
                else:
                    log.add('journald vacuum', 'safe', f'systemd journal is large/disk pressure detected (usage: {trunc(out, 80)}).', 'journalctl --vacuum-time=7d --vacuum-size=500M', 'skipped', f'dry-run (usage: {trunc(out, 80)})')
            else:
                log.add('journald vacuum', 'safe', f'systemd journal is large/disk pressure detected (usage: {trunc(out, 80)}).', 'journalctl --vacuum-time=7d --vacuum-size=500M', 'skipped', 'Root access required.')

    return total_freed

def ensure_service_running(name, log: ActionLog, dry_run=False, reason=''):
    if not which('systemctl'):
        log.add(f'service:{name}', 'safe', reason or 'systemctl is not available.', f'start {name}', 'skipped', 'systemctl not found.')
        return False
    st = _systemctl_status(name)
    if st.get('active'):
        return True
    if st.get('state') == 'not-found':
        log.add(f'service:{name}', 'sensitive', reason or f'{name} not found.', f'start {name}', 'manual', f'Unit {name} was not found (not-found). Install/provision is required.')
        return False
    if st.get('state') == 'unknown':
        log.add(f'service:{name}', 'info', reason or f'Status of {name} is unknown.', f'start {name}', 'skipped', 'Service status could not be determined; no action taken.')
        return False
    if not is_root():
        log.add(f'service:{name}', 'safe', reason or f'{name} is not active ({st.get("state")}).', f'start {name}', 'skipped', f'{name} is not active but root access is required to start it.')
        return False
    if dry_run:
        log.add(f'service:{name}', 'safe', reason or f'{name} is not active ({st.get("state")}).', f'systemctl start {name}', 'skipped', f'dry-run: {name} would be started.')
        return False
    rc, _, err = run(['systemctl', 'start', name], timeout=60)
    if rc == 0:
        ok = _systemctl_is_active(name)
        if ok:
            log.add(f'service:{name}', 'safe', reason or f'{name} was not active.', f'systemctl start {name}', 'fixed', f'{name} started successfully.', restarted=[name])
            return True
        log.add(f'service:{name}', 'safe', reason or f'{name} was not active.', f'systemctl start {name}', 'failed', f'Start command ran but {name} is still not active.')
        return False
    log.add(f'service:{name}', 'safe', reason or f'{name} was not active.', f'systemctl start {name}', 'failed', trunc(err, 200))
    return False


def restart_service(name, log: ActionLog, dry_run=False, reason='', severity='safe'):
    if not which('systemctl'):
        log.add(f'service:{name}', severity, reason, f'restart {name}', 'skipped', 'systemctl not found.')
        return False
    st = _systemctl_status(name)
    if st.get('state') == 'not-found':
        log.add(f'service:{name}', 'sensitive', reason, f'restart {name}', 'manual', f'Unit {name} was not found (not-found).')
        return False
    if st.get('state') == 'unknown':
        log.add(f'service:{name}', 'info', reason, f'restart {name}', 'skipped', 'Service status is unknown; restart was not performed.')
        return False
    if not is_root():
        log.add(f'service:{name}', severity, reason, f'restart {name}', 'skipped', 'Root access is required for restart.')
        return False
    if dry_run:
        log.add(f'service:{name}', severity, reason, f'systemctl restart {name}', 'skipped', 'dry-run')
        return False
    rc, _, err = run(['systemctl', 'restart', name], timeout=90)
    if rc == 0 and _systemctl_is_active(name):
        log.add(f'service:{name}', severity, reason, f'systemctl restart {name}', 'fixed', f'{name} was restarted and is active.', restarted=[name])
        return True
    if rc == 0:
        log.add(f'service:{name}', severity, reason, f'systemctl restart {name}', 'failed', f'Restart command ran but {name} is not active.')
        return False
    log.add(f'service:{name}', severity, reason, f'systemctl restart {name}', 'failed', trunc(err, 200))
    return False


def reload_nginx(log: ActionLog, dry_run=False, reason=''):
    if not which('nginx'):
        log.add('nginx', 'safe', reason, 'nginx reload', 'skipped', 'nginx is not installed.')
        return False
    # Always validate config before reload
    rc, out, err = run(['nginx', '-t'], timeout=20)
    if rc != 0:
        detail = trunc((err or out or 'nginx -t failed').splitlines()[-1], 220)
        log.add('nginx', 'sensitive', reason or 'nginx reload needed.', 'nginx -t && reload', 'failed', f'Nginx config is invalid; reload was not performed. {detail}')
        return False
    if not is_root():
        log.add('nginx', 'safe', reason or 'nginx reload needed.', 'nginx reload', 'skipped', 'Config is valid but reload requires root access.')
        return False
    if dry_run:
        log.add('nginx', 'safe', reason or 'nginx reload needed.', 'systemctl reload nginx', 'skipped', 'dry-run (config was valid).')
        return False
    rc, _, err = run(['systemctl', 'reload', 'nginx'], timeout=30)
    if rc != 0:
        # fallback restart only if reload failed and service maybe broken; but still restart is a bit stronger
        rc2, _, err2 = run(['systemctl', 'restart', 'nginx'], timeout=30)
        if rc2 == 0 and _systemctl_is_active('nginx'):
            log.add('nginx', 'sensitive', reason or 'nginx reload was needed.', 'reload failed -> restart nginx', 'fixed', f'Reload failed but restart succeeded. ({trunc(err,120)})', restarted=['nginx'])
            return True
        log.add('nginx', 'sensitive', reason or 'nginx reload was needed.', 'systemctl reload/restart nginx', 'failed', trunc(err2 or err, 200))
        return False
    if _systemctl_is_active('nginx'):
        log.add('nginx', 'safe', reason or 'Apply/fix nginx change.', 'systemctl reload nginx', 'fixed', 'Nginx reloaded (config was valid).', restarted=['nginx(reload)'])
        return True
    log.add('nginx', 'sensitive', reason, 'systemctl reload nginx', 'failed', 'Reload command ran but nginx is not active.')
    return False


def ensure_docker_container_running(name, log: ActionLog, dry_run=False, reason=''):
    if not which('docker'):
        log.add(f'container:{name}', 'safe', reason, f'docker start {name}', 'skipped', 'docker is not installed.')
        return False
    rc, out, _ = run(['docker', 'inspect', '-f', '{{.State.Running}}', name], timeout=10)
    if rc != 0:
        log.add(f'container:{name}', 'sensitive', reason, f'docker start {name}', 'skipped', f'Container {name} does not exist (recreate requires manual/compose review).')
        return False
    if out.strip() == 'true':
        return True
    if not is_root():
        # docker may work without root but usually needs root; we try anyway? better be explicit
        pass
    if dry_run:
        log.add(f'container:{name}', 'safe', reason, f'docker start {name}', 'skipped', 'dry-run')
        return False
    rc, _, err = run(['docker', 'start', name], timeout=60)
    if rc == 0:
        rc2, out2, _ = run(['docker', 'inspect', '-f', '{{.State.Running}}', name], timeout=10)
        if rc2 == 0 and out2.strip() == 'true':
            log.add(f'container:{name}', 'safe', reason, f'docker start {name}', 'fixed', f'Container {name} started.', restarted=[f'docker:{name}'])
            return True
    log.add(f'container:{name}', 'safe', reason, f'docker start {name}', 'failed', trunc(err, 200))
    return False


def check_port(host, port, timeout=2):
    try:
        s = socket.create_connection((host, port), timeout=timeout)
        s.close()
        return True
    except Exception:
        return False

def repair(ctx, dry_run=False, assume_yes=False):
    log = ActionLog()
    before = snapshot(ctx)
    before_score = compute_score(before)

    print(c('=== Pishkan Intelligent Auto Repair ===', BOLD))
    print(f"Start time: {before.get('timestamp')}")
    print(f"Mode: {'dry-run (no changes applied)' if dry_run else 'live execution'}")
    if not is_root():
        print(c('Warning: script is not running as root; repairs requiring system access may be skipped.', YELLOW))
    print()

    # 1) Disk / temp cleanup (safe) when disk pressure or stale temp exists
    disk = before['disk']
    disk_needs_cleanup = any((p.get('percent') or 0) >= 85 for p in disk.get('partitions', []))
    print(c('[1/8] Checking disk space and safe cleanup...', CYAN))
    cleanup_safe_paths(ctx, log, dry_run=dry_run, disk_pressure=disk_needs_cleanup)
    # report if still critical
    if disk_needs_cleanup:
        # after cleanup we don't rescan yet; report
        worst = max([p.get('percent') or 0 for p in disk.get('partitions', [])] or [0])
        if worst >= 95:
            log.add('disk', 'sensitive', f'Disk is still critically full ({worst:.1f}%).', 'Safe cleanup was performed but disk is still critical.', 'manual', 'Manual review required for large files/non-Pishkan logs/data growth. No business data was deleted.')

    # 2) Services (systemd) - safe restarts/starts
    print(c('[2/8] Checking core services (systemd)...', CYAN))
    services = before['services']
    for item in services.get('items', []):
        name = item.get('name')
        typ = item.get('type')
        load = item.get('load')
        state = item.get('state')
        active = item.get('active')
        if load == 'not-found':
            # cannot fix a missing unit safely
            if name in (ctx.get('service_name', 'pishkan-api'), 'nginx', 'postgresql', 'pishkan-backup.timer', 'pishkan-log-maintenance.timer'):
                log.add(f'service:{name}', 'sensitive', f'Unit {name} was not found on the system.', 'Install/recreate service', 'manual', 'systemd unit not found. You may need to run `pishkan install` / `pishkan provision` or review deployment.')
            continue
        if state == 'unknown':
            # core services get dedicated handling below; avoid duplicate noise
            if name not in (ctx.get('service_name', 'pishkan-api'), 'nginx', 'postgresql'):
                log.add(f'service:{name}', 'info', f'Status of {name} is unknown.', 'Check service status', 'skipped', 'systemd/status could not be determined; no action taken.')
            continue
        if typ == 'timer':
            if not active:
                # timers can be started/enabled? enabling is a bit config-changing; start is safe
                if is_root() and not dry_run:
                    rc, _, err = run(['systemctl', 'start', name], timeout=30)
                    if rc == 0 and _systemctl_is_active(name):
                        log.add(f'timer:{name}', 'safe', f'Timer {name} was not active ({state}).', f'systemctl start {name}', 'fixed', f'Timer {name} was started.', restarted=[name])
                    else:
                        log.add(f'timer:{name}', 'safe', f'Timer {name} was not active ({state}).', f'systemctl start {name}', 'failed', trunc(err, 200))
                elif not is_root():
                    log.add(f'timer:{name}', 'safe', f'Timer {name} was not active ({state}).', f'systemctl start {name}', 'skipped', 'Root access required.')
                else:
                    log.add(f'timer:{name}', 'safe', f'Timer {name} was not active ({state}).', f'systemctl start {name}', 'skipped', 'dry-run')
            continue
        # regular services
        if name == 'docker':
            # docker optional - if installed but inactive, try start
            if not active and load != 'not-found':
                ensure_service_running('docker', log, dry_run=dry_run, reason='Docker service is inactive.')
            continue
        if not active:
            # for core services try start
            ensure_service_running(name, log, dry_run=dry_run, reason=f'Service {name} is not active ({state}).')

    # 3) Nginx config/reload
    print(c('[3/8] Checking Nginx...', CYAN))
    web = before['website']
    nginx = web.get('nginx') or {}
    ncfg = web.get('nginx_config') or {}
    nginx_state = nginx.get('state')
    if nginx_state == 'not-installed':
        pass
    elif nginx_state == 'unknown':
        if ncfg.get('ok') is False:
            log.add('nginx-config', 'sensitive', 'Nginx config is invalid.', 'nginx -t (check)', 'manual', ncfg.get('detail', 'nginx -t failed.') + ' Automatic config repair was not attempted.')
        else:
            log.add('nginx', 'info', 'Nginx service status is unknown.', 'Check nginx', 'skipped', 'systemd status could not be determined; start/reload was not performed.')
    else:
        if ncfg.get('ok') is False:
            log.add('nginx-config', 'sensitive', 'Nginx config is invalid.', 'nginx -t (check)', 'manual', ncfg.get('detail', 'nginx -t failed.') + ' Automatic config repair was not attempted (routing risk).')
        elif not nginx.get('active'):
            # try start (valid config or unknown)
            if ncfg.get('ok') is True:
                ensure_service_running('nginx', log, dry_run=dry_run, reason='Nginx is not active but config is valid.')
            else:
                # config unknown; test first
                rc, _, err = run(['nginx', '-t'], timeout=20)
                if rc == 0:
                    ensure_service_running('nginx', log, dry_run=dry_run, reason='Nginx is not active; config test passed.')
                else:
                    log.add('nginx', 'sensitive', 'Nginx is not active and config is invalid/uncertain.', 'start nginx', 'skipped', f'nginx -t failed before start: {trunc(err, 160)}')
        else:
            # active; if public site/api failing but local ok maybe reload helps? be conservative
            if (web.get('public_site', {}) or {}).get('ok') is False or (web.get('public_api', {}) or {}).get('ok') is False:
                # could be many causes; don't blindly reload. Only reload if config valid and issue suggests stale state? skip.
                log.add('nginx', 'safe', 'Public site/API has issues but nginx is active.', 'Manual review', 'manual', 'Nginx is active; blind reload was not performed. Check nginx logs, config, DNS/SSL.')

    # SSL/TLS
    ssl = web.get('ssl') or {}
    if ssl.get('ok') is False:
        days = ssl.get('days_left')
        domain = ctx.get('domain', '')
        detail = f'TLS certificate is expired/near expiry (days_left={days}).'
        if which('certbot'):
            detail += ' Suggestion: run `certbot renew --dry-run` first, then `certbot renew` (requires root/network review).'
        log.add('ssl-cert', 'sensitive', f'TLS certificate has an issue ({ssl.get("detail", "")}).', 'Renew TLS certificate', 'manual', detail)

    # 4) Database
    print(c('[4/8] Checking PostgreSQL...', CYAN))
    db = before['database']
    svc = db.get('service') or {}
    conn = db.get('connection') or {}
    svc_state = svc.get('state', 'unknown')
    if svc_state == 'unknown':
        log.add('database-service', 'info', 'PostgreSQL service status is unknown.', 'Check PostgreSQL', 'skipped', 'systemd status could not be determined; start/restart was not performed.')
    elif not svc.get('active'):
        # start postgres (safe) - but NEVER delete data
        pg_name = svc.get('name') or 'postgresql'
        ensure_service_running(pg_name, log, dry_run=dry_run, reason=f'PostgreSQL is not active ({svc_state}).')
    else:
        if conn.get('ok') is False:
            # Service active but connection failed: could be auth/db missing/config drift; do NOT auto destructive repair
            log.add('database-connection', 'sensitive', 'PostgreSQL is active but application DB connection failed.', 'Diagnose DB connection', 'manual',
                    (conn.get('detail') or 'connection failed') + ' | Automatic repair was not attempted (data/config risk). Check PGUSER/PGPASSWORD/DB_NAME/pg_hba/service health.')
        elif conn.get('ok') is True:
            pass

    # 5) API local health
    print(c('[5/8] Checking local API...', CYAN))
    api_local = web.get('api_local') or {}
    api_name = ctx.get('service_name', 'pishkan-api')
    if api_local.get('ok') is False:
        # if service inactive, we already tried start. if active but unhealthy, do targeted restart once.
        st = _systemctl_status(api_name)
        if st.get('state') == 'unknown':
            log.add('api-health', 'info', 'Local API is not responding but service status is unknown.', 'Check API', 'skipped', 'systemd status could not be determined; automatic restart was not performed.')
        elif st.get('active'):
            # give a brief grace period (service may have just been started)
            time.sleep(2)
            port = str(ctx.get('api_port', '3000'))
            health_url = f'http://127.0.0.1:{port}/api/health'
            rc_h, _, _ = run(['curl', '-fsS', '--max-time', '5', health_url], timeout=10)
            if rc_h == 0:
                log.add('api-health', 'info', 'Local API did not respond initially but is healthy now.', 'health recheck', 'ok', f'API became healthy after a short wait ({health_url}).')
            else:
                restart_service(api_name, log, dry_run=dry_run, reason='Local API health check failed while service was active.', severity='safe')
                if not dry_run:
                    # wait for health after restart
                    for _ in range(6):
                        time.sleep(2)
                        rc_h2, _, _ = run(['curl', '-fsS', '--max-time', '5', health_url], timeout=10)
                        if rc_h2 == 0:
                            break
        else:
            # already handled in services, but ensure
            started = ensure_service_running(api_name, log, dry_run=dry_run, reason=f'Local API is not responding and service is not active ({st.get("state")}).')
            if started and not dry_run:
                port = str(ctx.get('api_port', '3000'))
                health_url = f'http://127.0.0.1:{port}/api/health'
                for _ in range(6):
                    time.sleep(2)
                    rc_h2, _, _ = run(['curl', '-fsS', '--max-time', '5', health_url], timeout=10)
                    if rc_h2 == 0:
                        break
    elif api_local.get('ok') is None:
        log.add('api-health', 'info', 'Local API health check could not be performed.', 'curl health', 'skipped', api_local.get('detail', 'unknown'))

    # 6) Email
    print(c('[6/8] Checking email service...', CYAN))
    email = before['email']
    if email.get('configured'):
        # ensure docker running
        dock = (before['services'].get('docker') or {})
        if dock.get('installed') and dock.get('active') is False:
            if dock.get('state') == 'unknown':
                log.add('docker', 'info', 'Docker is installed but service status is unknown.', 'Check docker', 'skipped', 'systemd status could not be determined; no action taken.')
            else:
                ensure_service_running('docker', log, dry_run=dry_run, reason='Docker is required for email service but is not active.')
        # container checks
        for ctn in email.get('containers', []):
            name = ctn.get('name')
            if not ctn.get('exists'):
                log.add(f'email:{name}', 'sensitive', f'Container {name} does not exist.', 'Recreate mail container', 'manual', 'Container is missing. No destructive automatic repair was attempted. If needed: review docker compose and `pishkan mail install` (admin confirmation required).')
                continue
            if not ctn.get('running'):
                ensure_docker_container_running(name, log, dry_run=dry_run, reason=f'Email container {name} is not running.')
            elif ctn.get('health') == 'unhealthy':
                # sensitive: restart unhealthy container
                if dry_run:
                    log.add(f'email:{name}', 'sensitive', f'Container {name} is unhealthy.', f'docker restart {name}', 'skipped', 'dry-run')
                elif not is_root() and which('docker'):
                    # may still work; try
                    rc, _, err = run(['docker', 'restart', name], timeout=90)
                    if rc == 0:
                        log.add(f'email:{name}', 'sensitive', f'Container {name} was unhealthy.', f'docker restart {name}', 'fixed', f'Container {name} was restarted.', restarted=[f'docker:{name}'])
                    else:
                        log.add(f'email:{name}', 'sensitive', f'Container {name} was unhealthy.', f'docker restart {name}', 'failed', trunc(err, 200))
                elif which('docker'):
                    rc, _, err = run(['docker', 'restart', name], timeout=90)
                    if rc == 0:
                        log.add(f'email:{name}', 'sensitive', f'Container {name} was unhealthy.', f'docker restart {name}', 'fixed', f'Container {name} was restarted.', restarted=[f'docker:{name}'])
                    else:
                        log.add(f'email:{name}', 'sensitive', f'Container {name} was unhealthy.', f'docker restart {name}', 'failed', trunc(err, 200))
                else:
                    log.add(f'email:{name}', 'sensitive', f'Container {name} was unhealthy.', f'docker restart {name}', 'skipped', 'docker is not available.')
        # if ports closed but containers running, report
        # refresh? no, report based on before
        for label in ('smtps_465', 'submission_587', 'imaps_993'):
            if email.get('ports', {}).get(label) is False:
                log.add(f'email-port:{label}', 'sensitive', f'Port {label} is not reachable.', 'Check mail port/config', 'manual', 'Port is closed/unreachable. Possible causes: firewall, docker port mapping, or mailserver config; no automatic repair was attempted.')
    else:
        log.add('email', 'info', 'Organizational email is not configured.', 'none', 'skipped', 'Email section is not configured/enabled on this server.')

    # 6b) Mail/webmail auto-repair (uses pishkan-mail repair when available)
    print(c('[6b] Checking mail/webmail auto-repair...', CYAN))
    mail_cli = shutil.which('pishkan-mail') or '/usr/local/bin/pishkan-mail'
    if (email.get('configured') or email.get('detected', {}).get('mail_env_exists')) and os.path.exists(mail_cli):
        mail_needs_fix = False
        if not (email.get('webmail') or {}).get('ok'):
            mail_needs_fix = True
        for ctn in email.get('containers', []):
            if not ctn.get('running') or ctn.get('health') == 'unhealthy':
                mail_needs_fix = True
        mail_tpl = os.path.join(ctx.get('mail_root', '/opt/pishkan/mail'), 'webmail-login.html')
        if not os.path.exists(mail_tpl) or os.path.isdir(mail_tpl):
            mail_needs_fix = True
        if mail_needs_fix:
            if is_root() and not dry_run:
                rc, out, err = run([mail_cli, 'repair'], timeout=180)
                detail = trunc((out or '')[-800:] or err, 800)
                if rc == 0:
                    log.add('mail-repair', 'sensitive', 'Mail/webmail issues detected.', f'{mail_cli} repair', 'fixed', detail or 'pishkan-mail repair completed.')
                else:
                    log.add('mail-repair', 'sensitive', 'Mail/webmail issues detected.', f'{mail_cli} repair', 'failed', detail or trunc(err, 300))
            elif not is_root():
                log.add('mail-repair', 'sensitive', 'Mail/webmail issues detected.', f'{mail_cli} repair', 'skipped', 'Root access required.')
            else:
                log.add('mail-repair', 'sensitive', 'Mail/webmail issues detected.', f'{mail_cli} repair', 'skipped', 'dry-run')
        else:
            log.add('mail-repair', 'info', 'Mail/webmail appears healthy.', 'none', 'skipped', 'No mail/webmail repair needed.')
    else:
        log.add('mail-repair', 'info', 'Mail auto-repair not applicable.', 'none', 'skipped', 'Mail not configured or pishkan-mail CLI not found.')

    # 7) Backup timer
    print(c('[7/8] Checking backups...', CYAN))
    bkp = before['backup']
    timer = bkp.get('timer') or {}
    if timer.get('exists') and not timer.get('active'):
        if is_root() and not dry_run:
            rc, _, err = run(['systemctl', 'start', 'pishkan-backup.timer'], timeout=30)
            if rc == 0 and _systemctl_is_active('pishkan-backup.timer'):
                log.add('backup-timer', 'safe', 'Backup timer was not active.', 'systemctl start pishkan-backup.timer', 'fixed', 'Backup timer was started.', restarted=['pishkan-backup.timer'])
            else:
                log.add('backup-timer', 'safe', 'Backup timer was not active.', 'systemctl start pishkan-backup.timer', 'failed', trunc(err, 200))
        elif not is_root():
            log.add('backup-timer', 'safe', 'Backup timer was not active.', 'systemctl start pishkan-backup.timer', 'skipped', 'Root access required.')
        else:
            log.add('backup-timer', 'safe', 'Backup timer was not active.', 'systemctl start pishkan-backup.timer', 'skipped', 'dry-run')
    if bkp.get('last_backup') is None:
        log.add('backup-missing', 'sensitive', 'No backup was found.', 'Create backup', 'manual', 'No backup exists. Automatic backup was not run by this command (may take time). Suggested: run `pishkan backup` manually.')
    elif (bkp.get('last_backup') or {}).get('age_hours', 0) > 48:
        log.add('backup-stale', 'sensitive', 'Last backup is stale.', 'Run backup', 'manual', 'Backup is stale. Automatic backup was not run; suggested: `pishkan backup`.')

    # 8) Docker service-level (non-mail) leftovers: docker installed but inactive already handled.

    # 7b) Permissions / paths (sensitive but safe when obvious)
    print(c('[7b] Checking sensitive paths and permissions...', CYAN))
    app_user = (ctx.get('deploy') or {}).get('APP_USER') or 'pishkan'
    # env / deploy config file permissions
    for label, path, fix_mode in [
        ('env-file', ctx.get('env_file', '/etc/pishkan/pishkan.env'), 0o640),
        ('deploy-conf', ctx.get('deploy_conf') or '/etc/pishkan/deploy.conf', 0o640),
    ]:
        if not path or not os.path.exists(path):
            continue
        try:
            st = os.stat(path)
            mode = st.st_mode & 0o777
            # should not be world-readable; group readable acceptable
            if mode & 0o077:
                if is_root() and not dry_run:
                    try:
                        os.chmod(path, fix_mode)
                        try:
                            gid = grp.getgrnam(app_user).gr_gid
                            os.chown(path, st.st_uid, gid)
                        except Exception:
                            pass
                        log.add(f'perm:{label}', 'sensitive', f'Permissions for {os.path.basename(path)} were too open ({oct(mode)}).', f'chmod {oct(fix_mode)} {path}', 'fixed', f'Permissions tightened to {oct(fix_mode)} for {path}.')
                    except Exception as e:
                        log.add(f'perm:{label}', 'sensitive', f'Permissions for {os.path.basename(path)} were too open ({oct(mode)}).', f'chmod {oct(fix_mode)} {path}', 'failed', str(e))
                elif not is_root():
                    log.add(f'perm:{label}', 'sensitive', f'Permissions for {os.path.basename(path)} are too open ({oct(mode)}).', f'chmod {oct(fix_mode)} {path}', 'skipped', 'Root access required.')
                else:
                    log.add(f'perm:{label}', 'sensitive', f'Permissions for {os.path.basename(path)} are too open ({oct(mode)}).', f'chmod {oct(fix_mode)} {path}', 'skipped', 'dry-run')
            else:
                log.add(f'perm:{label}', 'info', f'Permissions for {os.path.basename(path)} are acceptable.', 'none', 'ok', f'{path} mode={oct(mode)}')
        except Exception:
            pass
    # log dir
    log_dir = ctx.get('log_dir', '/var/log/pishkan')
    if not os.path.exists(log_dir):
        if is_root() and not dry_run:
            try:
                os.makedirs(log_dir, exist_ok=True)
                log.add('perm:log-dir', 'safe', f'Log directory does not exist ({log_dir}).', f'mkdir -p {log_dir}', 'fixed', f'Created directory {log_dir}.')
            except Exception as e:
                log.add('perm:log-dir', 'safe', f'Log directory does not exist ({log_dir}).', f'mkdir -p {log_dir}', 'failed', str(e))
        elif not is_root():
            log.add('perm:log-dir', 'safe', f'Log directory does not exist ({log_dir}).', f'mkdir -p {log_dir}', 'skipped', 'Root access required.')
        else:
            log.add('perm:log-dir', 'safe', f'Log directory does not exist ({log_dir}).', f'mkdir -p {log_dir}', 'skipped', 'dry-run')
    # uploads dir ownership - report only (sensitive)
    upload_dir = ctx.get('upload_dir')
    if upload_dir and os.path.exists(upload_dir):
        try:
            st = os.stat(upload_dir)
            owner = pwd.getpwuid(st.st_uid).pw_name
            if owner not in (app_user, 'root'):
                log.add('perm:uploads', 'sensitive', f'Unexpected upload directory owner ({owner}).', f'chown {app_user} {upload_dir}', 'manual', f'Current owner: {owner}; expected: {app_user}/root. Automatic ownership change was not performed (sensitive).')
        except Exception:
            pass

    # Final: detect abnormal resource usage and report (no blind kill)
    print(c('[8/8] Checking abnormal resource usage/processes...', CYAN))
    mem = before['memory']
    cpu = before['cpu']
    if (mem.get('ram_percent') or 0) >= 95 or (cpu.get('usage_percent') or 0) >= 95:
        top = (before['system'].get('top_cpu') or [])[:3]
        top_desc = ', '.join([f"{p['cmd']}(pid={p['pid']},cpu={p['cpu']}%)" for p in top]) or 'unknown'
        log.add('resource-pressure', 'sensitive', f"High resource pressure (RAM={fmt_pct(mem.get('ram_percent'))}, CPU={fmt_pct(cpu.get('usage_percent'))}).", 'kill/restart process', 'manual', f'Top consumers: {top_desc}. Automatic kill/restart was not performed (risk to service/data). Investigate root cause first.')
    else:
        log.add('resource-pressure', 'info', 'No critical resource pressure detected.', 'none', 'ok', 'RAM/CPU are not in a critical range.')

    # 9) Config drift / dependencies (report)
    is_pishkan_host = os.path.exists('/etc/pishkan') or os.path.exists('/opt/pishkan') or os.path.exists(ctx.get('env_file',''))
    env_file = ctx.get('env_file', '/etc/pishkan/pishkan.env')
    if is_pishkan_host and not os.path.exists(env_file):
        log.add('config:env-missing', 'sensitive', f'Main env file not found ({env_file}).', 'Recreate config', 'manual', 'Env file is missing. Review install/provision. Safe automatic repair is not possible without it.')
    deploy_conf = ctx.get('deploy_conf') or os.path.join(ctx.get('config_dir', '/etc/pishkan'), 'deploy.conf')
    if is_pishkan_host and not os.path.exists(deploy_conf):
        log.add('config:deploy-conf-missing', 'sensitive', f'deploy.conf not found ({deploy_conf}).', 'Recreate config', 'manual', 'deploy.conf is missing; review `pishkan provision` if needed.')

    missing_deps = []
    for cmd in ['curl', 'tar']:
        if not which(cmd):
            missing_deps.append(cmd)
    if before.get('database', {}).get('connection', {}).get('ok') is None and not which('psql') and which('systemctl'):
        missing_deps.append('psql (postgresql-client)')
    if email.get('configured') and not which('docker'):
        missing_deps.append('docker')
    if missing_deps:
        log.add('dependencies', 'sensitive', f'Missing required dependencies: {", ".join(missing_deps)}', 'Check/install dependency', 'manual', 'Automatic package installation was not performed (system change/admin decision required).')

    # Re-check
    print()
    print(c('Re-checking status after repair...', CYAN))
    after = snapshot(ctx)
    after_score = compute_score(after)

    return {
        'before': before,
        'before_score': before_score,
        'after': after,
        'after_score': after_score,
        'actions': log.items,
        'summary': log.summary(),
        'dry_run': dry_run,
    }

def render_repair_report(result):
    before_score = result['before_score']
    after_score = result['after_score']
    summary = result['summary']
    actions = result['actions']
    after = result['after']

    print()
    print(c('═══════════════════════════════════════════════════════════════════════', CYAN))
    print(c('  AUTO REPAIR REPORT', BOLD))
    print(c('═══════════════════════════════════════════════════════════════════════', CYAN))

    # Score before/after
    b = before_score.get('overall_percent')
    a = after_score.get('overall_percent')
    b_st = before_score.get('overall_status', 'unknown')
    a_st = after_score.get('overall_status', 'unknown')
    def fmt_score(v, st):
        if v is None:
            return badge('unknown') + ' unknown'
        col = GREEN if v >= 90 else YELLOW if v >= 70 else RED
        return badge(st) + ' ' + c(f'{v}/100', col + BOLD)
    print(f"  Health score (before): {fmt_score(b, b_st)}")
    print(f"  Health score (after):  {fmt_score(a, a_st)}")
    if b is not None and a is not None:
        delta = a - b
        if delta > 0:
            print(f"  Score change:          {c('+' + str(delta), GREEN)}")
        elif delta < 0:
            print(f"  Score change:          {c(str(delta), RED)}")
        else:
            print(f"  Score change:          {c('0 (no change)', YELLOW)}")
    print()

    # Summary
    print(f"  Issues found:          {summary.get('found', 0)}")
    print(f"  Issues fixed:          {summary.get('fixed', 0)}")
    print(f"  Failed actions:        {summary.get('failed', 0)}")
    print(f"  Manual/skipped:        {summary.get('skipped', 0)}")
    print(f"  Total checks/actions:  {summary.get('checked', 0)}")
    restarts = summary.get('restarts') or []
    print(f"  Services restarted/reloaded: {', '.join(restarts) if restarts else 'none'}")
    freed = summary.get('freed_bytes', 0)
    print(f"  Disk freed:            {fmt_bytes(freed) if freed else '0 B'}")
    print()

    # Site/API status after repair
    web = after.get('website', {})
    api = web.get('api_local') or {}
    pub_site = web.get('public_site') or {}
    pub_api = web.get('public_api') or {}
    print(f"  {BOLD}Site/API status after repair:{RESET}")
    api_st = 'ok' if api.get('ok') is True else ('crit' if api.get('ok') is False else 'unknown')
    print(f"    - Local API:  {badge(api_st)} {api.get('detail','unknown')}")
    if pub_site.get('status_code'):
        print(f"    - Public site: {badge('ok' if pub_site.get('ok') else 'warn')} HTTP {pub_site.get('status_code')} ({pub_site.get('url','')})")
    else:
        print(f"    - Public site: {badge('unknown')} {pub_site.get('detail','unknown')}")
    if pub_api.get('status_code'):
        print(f"    - Public API:  {badge('ok' if pub_api.get('ok') else 'warn')} HTTP {pub_api.get('status_code')} ({pub_api.get('url','')})")
    else:
        print(f"    - Public API:  {badge('unknown')} {pub_api.get('detail','unknown')}")
    print()

    # Actions detail
    print(f"  {BOLD}Action details:{RESET}")
    print(f"  {'#':<3} {'Result':<10} {'Severity':<10} {'Issue/Action'}")
    print(f"  {'-'*3} {'-'*10} {'-'*10} {'-'*60}")
    for i, a in enumerate(actions, 1):
        result = a.get('result', 'unknown')
        sev = a.get('severity', 'info')
        title = trunc(a.get('issue', ''), 58)
        print(f"  {i:<3} {status_label(result):<10} {sev:<10} {title}")
        if a.get('cause'):
            print(f"      Cause: {trunc(a['cause'], 120)}")
        if a.get('action'):
            print(f"      Action: {trunc(a['action'], 120)}")
        if a.get('detail'):
            print(f"      Detail: {trunc(a['detail'], 160)}")
        if a.get('freed_bytes'):
            print(f"      Freed: {fmt_bytes(a['freed_bytes'])}")

    # Remaining issues
    remaining = []
    for a in actions:
        if a.get('result') in ('failed', 'manual', 'skipped') and a.get('severity') in ('sensitive', 'dangerous', 'safe'):
            # skip purely informational 'ok/skipped' noise? include manual/failed
            if a.get('result') in ('failed', 'manual'):
                remaining.append(a)
            elif a.get('result') == 'skipped' and ('root access' in (a.get('detail') or '').lower() or 'manual' in (a.get('detail') or '').lower()):
                remaining.append(a)
    # also include after-score issues
    after_issues = after_score.get('main_issues') or []
    print()
    print(f"  {BOLD}Remaining issues / recommended actions:{RESET}")
    if remaining:
        seen = set()
        n = 0
        for a in remaining:
            key = (a.get('issue'), a.get('detail'))
            if key in seen:
                continue
            seen.add(key)
            n += 1
            print(f"   {n}. [{status_label(a.get('result'))}] {a.get('issue')}")
            if a.get('detail'):
                print(f"      -> {trunc(a.get('detail'), 180)}")
    elif after_issues:
        for i, issue in enumerate(after_issues, 1):
            print(f"   {i}. {badge(issue['status'])} {issue['section']}: {issue['reason']}")
    else:
        print(c('   No remaining critical/warning issues detected.', GREEN))

    print()
    print(c('  Safety notes:', DIM))
    print(c('  - No database/user/file/email/volume data was deleted.', DIM))
    print(c('  - Sensitive/dangerous actions (DB restore, rebuild, data deletion, reboot) require explicit admin confirmation.', DIM))
    print(c('  - If the root cause is config/data/external infrastructure, no automatic repair was attempted and it was marked for manual review.', DIM))


def main():
    parser = argparse.ArgumentParser(description='Pishkan server health dashboard / auto repair')
    parser.add_argument('--mode', choices=['status', 'repair'], default='status')
    parser.add_argument('--json', action='store_true', help='JSON output (status mode)')
    parser.add_argument('--dry-run', action='store_true', help='Repair: diagnose only, no changes')
    parser.add_argument('--yes', action='store_true', help='Repair: confirm dangerous prompts automatically (NOT recommended)')
    parser.add_argument('--sample-seconds', type=float, default=0.4, help='CPU sample window seconds')
    args = parser.parse_args()

    ctx = detect_context()

    if args.mode == 'status':
        snap = snapshot(ctx)
        score = compute_score(snap)
        if args.json:
            print_json(snap, score)
        else:
            render_dashboard(snap, score)
        # Exit code: 0 ok/warn/unknown, 2 critical (useful for automation) - but keep 0 for panel UX? 
        # Better exit 0 always; the dashboard shows status. Using non-zero may confuse panel.
        return 0

    if args.mode == 'repair':
        # dangerous actions require confirmation unless --yes AND interactive acknowledgement was given.
        # We never do dangerous actions automatically in this script anyway.
        result = repair(ctx, dry_run=args.dry_run, assume_yes=args.yes)
        render_repair_report(result)
        # write a small report artifact for audit (safe, local)
        report_path = os.environ.get('PISHKAN_REPAIR_REPORT', '')
        if report_path:
            try:
                os.makedirs(os.path.dirname(report_path), exist_ok=True)
                with open(report_path, 'w', encoding='utf-8') as f:
                    json.dump({
                        'timestamp': now_iso(),
                        'dry_run': result['dry_run'],
                        'before_score': result['before_score'],
                        'after_score': result['after_score'],
                        'summary': result['summary'],
                        'actions': result['actions'],
                    }, f, ensure_ascii=False, indent=2)
            except Exception:
                pass
        return 0

    return 1


if __name__ == '__main__':
    sys.exit(main())
