"""Structural checks; actual Roundcube login still needs a live integration test."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]


class WebmailTemplateTests(unittest.TestCase):
    def test_roundcube_remains_responsible_for_login_and_messages(self):
        template = (ROOT / 'scripts/mail/webmail-login.html').read_text()
        self.assertIn('<roundcube:include file="includes/layout.html" />', template)
        self.assertIn('<roundcube:include file="includes/footer.html" />', template)
        self.assertIn('<roundcube:form id="login-form" name="login-form" method="post"', template)
        self.assertIn('<roundcube:object name="loginform" form="login-form"', template)
        self.assertEqual(template.count('name="loginform"'), 1)
        self.assertIn('<roundcube:container name="loginfooter"', template)
        self.assertNotIn('<input', template.lower())
        self.assertNotIn('<script', template.lower())

    def test_install_and_update_supply_same_template(self):
        compose = (ROOT / 'scripts/mail/docker-compose.mail.yml').read_text()
        self.assertIn('./webmail-login.html:/var/www/html/skins/elastic/templates/login.html:ro', compose)
        for file in ('scripts/install.sh', 'scripts/pishkan'):
            source = (ROOT / file).read_text()
            self.assertIn('install -m 0644 "${CURRENT_LINK}/scripts/mail/webmail-login.html" /usr/local/share/pishkan/webmail-login.html', source)
        source = (ROOT / 'scripts/mail/pishkan-mail').read_text()
        self.assertIn('install -m 0644 "$login_template" "${MAIL_ROOT}/webmail-login.html"', source)


if __name__ == '__main__':
    unittest.main()
