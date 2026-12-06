import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
script = (ROOT/'scripts/mail/pishkan-mail').read_text()
functions = script[script.index('accounts_file()'):script.index('\ncmd_list()')]

class MailAccountMoves(unittest.TestCase):
    def test_suspend_last_and_match_exact_address(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); (root/'config').mkdir()
            accounts=root/'config/postfix-accounts.cf'; suspended=root/'config/suspended-accounts.cf'
            accounts.write_text('bob@office.ir|hash1\nnotbob@office.ir|hash2\n')
            bash='''set -euo pipefail
MAIL_ROOT="$1"; C=""; G=""; Y=""; R=""; B=""
say() { :; }; die() { echo "$*" >&2; exit 1; }
load_env() { :; }; require_running() { :; }
valid_address() { return 0; }
''' + functions + '''
cmd_disable bob@office.ir
cmd_disable notbob@office.ir
cmd_enable bob@office.ir
'''
            subprocess.run(['bash','-c',bash,'-',tmp],check=True,timeout=5)
            self.assertEqual(accounts.read_text(),'bob@office.ir|hash1\n')
            self.assertEqual(suspended.read_text(),'notbob@office.ir|hash2\n')

if __name__ == '__main__': unittest.main()
