#!/usr/bin/env bash
# Read-only observations. Only fixed labels, states and numeric capacity go to Checks.
set -eu
export LC_ALL=C
notice() { printf '::notice::%s\n' "$*"; }
priv=()
if [ "$(id -u)" -eq 0 ]; then
  notice 'Administrative access: root'
elif sudo -n true 2>/dev/null; then
  priv=(sudo -n)
  notice 'Administrative access: passwordless sudo probe passed'
else
  notice 'Administrative access: unavailable; protected paths may not be verifiable'
fi
check_file() {
  if "${priv[@]}" test -f "$2"; then
    notice "$1: present"
  else
    notice "$1: not detected"
  fi
}
check_file 'Standard Pishkan install marker' /var/lib/pishkan/.install-complete
check_file 'Standard application environment' /etc/pishkan/pishkan.env
check_file 'Standard domain manifest' /etc/pishkan/deploy.conf
check_file 'OS reboot marker' /run/reboot-required
for unit in pishkan-api nginx postgresql docker; do
  state=$(systemctl is-active "$unit.service" 2>/dev/null || true)
  case "$state" in
    active|inactive|failed|activating|deactivating) ;;
    *) state=unknown ;;
  esac
  notice "$unit.service: $state"
done
if command -v docker >/dev/null 2>&1; then
  if images=$("${priv[@]}" docker ps -a --format '{{.Image}}' 2>/dev/null); then
    for component in docker-mailserver roundcube; do
      if grep -qiF "$component" <<< "$images"; then
        notice "$component container image detected"
      else
        notice "$component container image not detected (custom deployments may differ)"
      fi
    done
  else
    notice 'Docker container inventory unavailable'
  fi
fi
free=$(df -Pk /var | awk 'NR == 2 {print $4}')
case "$free" in ''|*[!0-9]*) notice '/var free space: unknown';; *) notice "/var free space: $free KiB";; esac
notice 'Read-only audit finished; does not establish migration readiness'
