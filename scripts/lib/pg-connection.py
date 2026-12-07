#!/usr/bin/env python3
"""Split a restricted PostgreSQL URI read on stdin into NUL-separated fields.

No secret goes into argv or error messages. Output is an internal pipe, not a
log. Refuse unsupported libpq URI options rather than silently target another
database or discard TLS requirements. Used by the root lifecycle CLI only.
"""
import sys
import re
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

ALLOWED = {'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'connect_timeout', 'application_name', 'target_session_attrs', 'password', 'sslpassword'}


def main():
    raw = sys.stdin.read(65537)
    if len(raw) > 65536 or any(c in raw for c in '\r\n\x00'):
        raise ValueError('invalid URI')
    parsed = urlsplit(raw)
    if parsed.scheme not in ('postgres', 'postgresql') or parsed.fragment:
        raise ValueError('invalid URI')
    if not parsed.username or not parsed.hostname or not parsed.path.startswith('/') or len(parsed.path) <= 1:
        raise ValueError('missing connection fields')
    if not re.fullmatch(r'[A-Za-z0-9._:-]+', parsed.hostname) or parsed.port is not None and not 1 <= parsed.port <= 65535:
        raise ValueError('unsupported host')
    decoded_database = unquote(parsed.path[1:], errors='strict')
    decoded_username = unquote(parsed.username, errors='strict')
    if not decoded_database or not decoded_username or any(c in decoded_database + decoded_username for c in '\x00\r\n'):
        raise ValueError('invalid connection fields')
    pairs = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True)
    if any(key not in ALLOWED for key, _ in pairs) or len({key for key, _ in pairs}) != len(pairs):
        raise ValueError('unsupported or repeated option')
    if any(any(c in key + value for c in '\x00\r\n') for key, value in pairs):
        raise ValueError('invalid URI option')
    values = dict(pairs)
    password_present = 'password' in values or parsed.password is not None
    password = values.get('password', unquote(parsed.password, errors='strict') if parsed.password is not None else '')
    ssl_present = 'sslpassword' in values
    ssl_password = values.get('sslpassword', '')
    if any(c in password + ssl_password for c in '\x00\r\n'):
        raise ValueError('invalid password')
    # Keep the encoded user and host, not the password. A fixed default port
    # avoids libpq selecting an unrelated inherited PGPORT.
    host = parsed.hostname
    if ':' in host:
        host = f'[{host}]'
    netloc = f'{parsed.username}@{host}:{parsed.port or 5432}'
    options = [(k, v) for k, v in pairs if k not in ('password', 'sslpassword')]
    clean = urlunsplit((parsed.scheme, netloc, parsed.path, urlencode(options), ''))
    fields = (clean, password, '1' if password_present else '0', ssl_password, '1' if ssl_present else '0')
    sys.stdout.buffer.write(b'\0'.join(x.encode('utf-8') for x in fields) + b'\0')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, UnicodeError):
        print('Invalid or unsupported PostgreSQL connection configuration.', file=sys.stderr)
        sys.exit(1)
