#!/usr/bin/env python3
"""Socket-activated, narrow mail admin bridge. Never executes caller-supplied commands.

The systemd socket is owned by root:pishkan, mode 0660; SO_PEERCRED additionally
restricts clients to the service UID or root. No passwords are logged or passed
as host command-line arguments. Docker exec may briefly expose a password inside
the mail container while docker-mailserver hashes it.
"""
import json
import os
import pwd
import re
import socket
import socketserver
import struct
import subprocess

MAIL_ROOT = '/opt/pishkan/mail'
CLI = '/usr/local/bin/pishkan-mail'
DOCKER = '/usr/bin/docker'
MAX_REQUEST = 8192
ADDRESS = re.compile(r'^[a-z0-9](?:[a-z0-9._-]{0,29}[a-z0-9])?@[a-z0-9.-]+\.[a-z]{2,}$')
DOMAIN = re.compile(r'^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$')


def domain():
    try:
        with open(f'{MAIL_ROOT}/mail.env', encoding='utf-8') as f:
            for line in f:
                if line.startswith('MAIL_DOMAIN='):
                    value = line.rstrip('\r\n').split('=', 1)[1]
                    if DOMAIN.fullmatch(value):
                        return value
    except OSError:
        pass
    return ''


def run(args, input_data=None):
    try:
        result = subprocess.run(args, input=input_data, text=True, capture_output=True, timeout=90,
                                env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'})
        # Do not forward arbitrary stderr/stdout, which could contain a secret.
        return result.returncode == 0, result.stdout
    except (OSError, subprocess.TimeoutExpired):
        return False, ''


def mailbox_list(mail_domain):
    result = []
    for filename, active in [('postfix-accounts.cf', True), ('suspended-accounts.cf', False)]:
        try:
            with open(f'{MAIL_ROOT}/config/{filename}', encoding='utf-8') as f:
                for line in f:
                    address = line.split('|', 1)[0].strip()
                    if ADDRESS.fullmatch(address) and address.rsplit('@', 1)[1] == mail_domain:
                        result.append({'address': address, 'active': active})
        except FileNotFoundError:
            continue
    return result


def handle(request):
    if not isinstance(request, dict) or set(request) - {'action', 'address', 'password'}:
        return {'ok': False, 'error': 'invalid_request'}
    action = request.get('action')
    if action == 'status' and set(request) == {'action'}:
        ok, output = run([CLI, 'status', '--json'])
        if not ok: return {'ok': False, 'error': 'status_unavailable'}
        try:
            status = json.loads(output)
            if not isinstance(status.get('installed'), bool) or not isinstance(status.get('running'), bool):
                raise ValueError('invalid status')
            return {'ok': True, 'status': {k: status.get(k) for k in ('installed', 'running', 'domain', 'hostname')}}
        except (ValueError, AttributeError):
            return {'ok': False, 'error': 'status_unavailable'}
    mail_domain = domain()
    if not mail_domain:
        return {'ok': False, 'error': 'not_configured'}
    if action == 'list' and set(request) == {'action'}:
        try:
            accounts = mailbox_list(mail_domain)
            if len({a['address'] for a in accounts}) != len(accounts):
                return {'ok': False, 'error': 'operation_failed'}
            return {'ok': True, 'mailboxes': accounts}
        except OSError:
            return {'ok': False, 'error': 'operation_failed'}
    address = request.get('address')
    expected = {'action', 'address', 'password'} if action in ('add', 'passwd') else {'action', 'address'}
    if (action not in ('add', 'passwd', 'enable', 'disable', 'del') or set(request) != expected
            or not isinstance(address, str) or not ADDRESS.fullmatch(address)
            or address.rsplit('@', 1)[1] != mail_domain):
        return {'ok': False, 'error': 'invalid_request'}
    if action in ('add', 'passwd'):
        password = request.get('password')
        if not isinstance(password, str) or not 8 <= len(password) <= 128 or any(c in password for c in '\0\r\n'):
            return {'ok': False, 'error': 'invalid_request'}
        # docker-mailserver prompts twice when the password argument is absent.
        # No shell, and neither the docker client nor CLI sees the secret in argv.
        op = 'add' if action == 'add' else 'update'
        ok, _ = run([DOCKER, 'exec', '-i', 'pishkan-mail', 'setup', 'email', op, address], password + '\n' + password + '\n')
    else:
        ok, _ = run([CLI, action, address])
    return {'ok': ok, **({} if ok else {'error': 'operation_failed'})}


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(10)
        try:
            _, uid, _ = struct.unpack('3i', self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
            if uid not in (0, pwd.getpwnam('pishkan').pw_uid): return
            line = self.rfile.readline(MAX_REQUEST + 1)
            if len(line) > MAX_REQUEST or not line.endswith(b'\n'): return
            result = handle(json.loads(line))
            self.wfile.write((json.dumps(result, ensure_ascii=False) + '\n').encode())
        except (ValueError, OSError, KeyError, UnicodeError):
            return


class Server(socketserver.UnixStreamServer):
    allow_reuse_address = False


def main():
    # systemd creates, owns, and removes the socket. Do not trust an env path.
    if int(os.environ.get('LISTEN_PID', '0')) != os.getpid() or os.environ.get('LISTEN_FDS') != '1':
        raise SystemExit('Socket activation required')
    server = Server('/run/pishkan-mail-helper.sock', Handler, bind_and_activate=False)
    server.socket.close()
    server.socket = socket.fromfd(3, socket.AF_UNIX, socket.SOCK_STREAM)
    server.serve_forever()


if __name__ == '__main__':
    main()
