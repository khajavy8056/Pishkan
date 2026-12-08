#!/usr/bin/env python3
"""Local FTPS fixture. Caller provides a test-only key and trusted certificate."""
import os
import sys
from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import TLS_FTPHandler
from pyftpdlib.servers import FTPServer

port, root, user, password, certificate, key = sys.argv[1:]
os.makedirs(root, exist_ok=True)
authorizer = DummyAuthorizer()
authorizer.add_user(user, password, root, perm='elradfmwMT')
handler = TLS_FTPHandler
handler.authorizer = authorizer
handler.certfile = certificate
handler.keyfile = key
handler.tls_control_required = True
handler.tls_data_required = True
handler.passive_ports = range(60100, 60200)
server = FTPServer(('127.0.0.1', int(port)), handler)
print(f'READY {port}', flush=True)
server.serve_forever()
