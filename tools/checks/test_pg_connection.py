#!/usr/bin/env python3
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / 'scripts/lib/pg-connection.py'


class ConnectionTests(unittest.TestCase):
    def parse(self, uri):
        return subprocess.run(['python3', str(HELPER)], input=uri.encode(), capture_output=True)

    def test_uri_secrets_removed_and_tls_options_preserved(self):
        result = self.parse('postgresql://someone:p%40ss%3Aword@db.example:5433/another_db?sslmode=verify-full&password=query%40secret&sslpassword=tls%21')
        self.assertEqual(result.returncode, 0)
        clean, password, has_password, ssl, has_ssl, end = result.stdout.decode().split('\0')
        self.assertEqual(clean, 'postgresql://someone@db.example:5433/another_db?sslmode=verify-full')
        self.assertEqual((password, has_password, ssl, has_ssl, end), ('query@secret', '1', 'tls!', '1', ''))
        self.assertNotIn(b'secret', clean.encode())

    def test_invalid_or_ambiguous_uri_fails_closed_without_disclosing(self):
        for uri in ('postgres://someone:secret@db.example/db?dbname=other',
                    'postgres://someone:secret@db.example/db?host=other',
                    'postgres://someone:secret@db.example/db?sslmode=require&sslmode=disable',
                    'postgres://someone:secret@db.example/',
                    'postgres://someone:secret@db.example/db?sslpassword=%00',
                    'not-a-uri-secret'):
            result = self.parse(uri)
            self.assertNotEqual(result.returncode, 0, uri)
            self.assertEqual(result.stdout, b'')
            self.assertNotIn(b'secret', result.stderr)

    def test_staging_override_is_strict_and_cannot_target_the_original(self):
        uri = 'postgres://person:secret@db.example:5432/production?sslmode=require'
        name = 'pishkan_restore_' + 'a' * 24
        result = subprocess.run(['python3', str(HELPER), name], input=uri.encode(), capture_output=True)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.decode().split('\0')[0], f'postgres://person@db.example:5432/{name}?sslmode=require')
        for target in ('production', 'pishkan_restore_123', name + ';DROP', name):
            original = uri if target != name else f'postgres://person:secret@db.example/{name}'
            result = subprocess.run(['python3', str(HELPER), target], input=original.encode(), capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn(b'secret', result.stderr)

    def test_shell_tool_passes_secret_in_environment_not_command_arguments(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            program = root / 'pg_dump'
            program.write_text('#!/bin/bash\nprintf "%s\\n" "$@" > "$ARGS_CAPTURE"\nprintf "%s" "$PGPASSWORD" > "$PASS_CAPTURE"\n')
            program.chmod(0o700)
            envfile = root / 'env'
            envfile.write_text('DATABASE_URL=postgres://someuser:p%40ss%3Aword@127.0.0.1:5432/custom_database?sslmode=require\n')
            env = dict(os.environ, ENV_FILE=str(envfile), SCRIPT_DIR=str(ROOT / 'scripts'),
                       ARGS_CAPTURE=str(root / 'args'), PASS_CAPTURE=str(root / 'pass'))
            command = '. scripts/lib/common.sh; pishkan_pg_tool "$1" --format=custom'
            proc = subprocess.run(['bash', '-c', command, '_', str(program)], cwd=ROOT, env=env, capture_output=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            args = (root / 'args').read_text()
            self.assertIn('postgres://someuser@127.0.0.1:5432/custom_database?sslmode=require', args)
            self.assertIn('--no-password', args)
            self.assertNotIn('p%40ss', args)
            self.assertNotIn('p@ss:word', args)
            self.assertEqual((root / 'pass').read_text(), 'p@ss:word')


if __name__ == '__main__':
    unittest.main()
