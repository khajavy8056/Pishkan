import importlib.util
import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('mail_helper', ROOT / 'scripts/mail/pishkan-mail-helper.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class MailHelperTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / 'config').mkdir()
        (self.root / 'mail.env').write_text('MAIL_DOMAIN=office.ir\n', encoding='utf-8')
        self.path_patch = patch.object(helper, 'MAIL_ROOT', str(self.root))
        self.path_patch.start()
        self.addCleanup(self.path_patch.stop)

    def test_only_whitelisted_operations_and_local_domain(self):
        with patch.object(helper, 'run') as run:
            for req in [
                {'action':'install'}, {'action':'tls'}, {'action':'status','address':'x'},
                {'action':'del','address':'admin@other.ir'}, {'action':'del','address':'$(id)@office.ir'},
                {'action':'add','address':'a@office.ir','password':'a'*8,'command':'id'},
                {'action':'add','address':'a@office.ir','password':'1234567\nmalicious'},
            ]:
                self.assertFalse(helper.handle(req)['ok'], req)
            run.assert_not_called()

    def test_password_not_passed_as_argv_or_output(self):
        secret = 'secret-password!'
        with patch.object(helper, 'run', return_value=(True, 'unused')) as run:
            response = helper.handle({'action':'add','address':'system@office.ir','password':secret})
            self.assertTrue(response['ok'])
            args, input_data = run.call_args.args
            self.assertNotIn(secret, repr(args))
            self.assertEqual(input_data, secret + '\n' + secret + '\n')
            self.assertNotIn(secret, json.dumps(response))

    def test_outputs_do_not_leak_raw_errors(self):
        with patch.object(helper, 'run', return_value=(False, 'secret stdout')):
            self.assertEqual(helper.handle({'action':'del','address':'a@office.ir'}), {'ok':False,'error':'operation_failed'})

    def test_lists_existing_and_suspended_without_password_hashes(self):
        (self.root/'config/postfix-accounts.cf').write_text('existing@office.ir|{hash}private\nwrong@other.ir|secret\n', encoding='utf-8')
        (self.root/'config/suspended-accounts.cf').write_text('paused@office.ir|{hash}private2\n', encoding='utf-8')
        result = helper.handle({'action':'list'})
        self.assertEqual(result['mailboxes'], [
            {'address':'existing@office.ir','active':True}, {'address':'paused@office.ir','active':False},
        ])
        self.assertNotIn('private', json.dumps(result))

    def test_real_unix_socket_handler_and_peer_credentials(self):
        path = str(self.root/'test.sock')
        # The server itself is the real handler; no root/systemd required for this protocol test.
        with patch.object(helper.pwd, 'getpwnam') as pw, patch.object(helper, 'run', return_value=(True, '{"installed":true,"running":true,"domain":"office.ir","hostname":"mail"}')):
            pw.return_value.pw_uid = os.getuid()
            with helper.Server(path, helper.Handler) as server:
                import threading
                thread = threading.Thread(target=server.handle_request)
                thread.start()
                with socket.socket(socket.AF_UNIX) as client:
                    client.connect(path)
                    client.sendall(b'{"action":"status"}\n')
                    response = json.loads(client.recv(4096))
                thread.join(timeout=5)
                self.assertTrue(response['ok'])
                self.assertEqual(response['status']['domain'], 'office.ir')


if __name__ == '__main__': unittest.main()
