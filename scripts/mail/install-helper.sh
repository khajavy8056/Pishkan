#!/usr/bin/env bash
# Run as root by install/update. Never grants API sudo or Docker-group access.
set -euo pipefail
release="${1:?release path required}"
install -d -m 0755 /usr/local/lib/pishkan
install -m 0755 "$release/scripts/mail/pishkan-mail-helper.py" /usr/local/lib/pishkan/pishkan-mail-helper.py
install -m 0644 "$release/deploy/systemd/pishkan-mail-helper.service" /etc/systemd/system/pishkan-mail-helper.service
install -m 0644 "$release/deploy/systemd/pishkan-mail-helper.socket" /etc/systemd/system/pishkan-mail-helper.socket
systemctl daemon-reload
systemctl enable --now pishkan-mail-helper.socket
# Restart an already running helper so it uses this release; do not start it if idle.
systemctl try-restart pishkan-mail-helper.service
# Remove only the exact old installer-generated unrestricted sudo rule.
if [ -f /etc/sudoers.d/pishkan-mail ] && [ "$(cat /etc/sudoers.d/pishkan-mail)" = 'pishkan ALL=(root) NOPASSWD: /usr/local/bin/pishkan-mail' ]; then
  rm /etc/sudoers.d/pishkan-mail
fi
