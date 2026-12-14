#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — Ubuntu Server one-command installer
#
#   Use the immutable PISHKAN_COMMIT examples in README.md or docs/INSTALL.md; do not pipe from a floating branch.
#
# or from a checkout:
#
#   sudo bash scripts/install.sh
#
# The installer is idempotent: running it again on an existing installation
# only fills in what is missing and never drops the database, uploads or
# administrator accounts. Use the `pishkan` CLI for updates and restores.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

INSTALL_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [ -f "${INSTALL_SCRIPT_DIR}/lib/common.sh" ]; then
  # shellcheck source=lib/common.sh
  . "${INSTALL_SCRIPT_DIR}/lib/common.sh"
  # shellcheck source=lib/config.sh
  . "${INSTALL_SCRIPT_DIR}/lib/config.sh"
  # shellcheck source=lib/net.sh
  . "${INSTALL_SCRIPT_DIR}/lib/net.sh"
else
  # Piped execution: fetch the helpers next to this script. The library is
  # pinned to the same commit as the code, so a half-updated helper set is
  # impossible.
  TMP_LIB="$(mktemp -d)"
  trap 'rm -rf "$TMP_LIB"' EXIT
  COMMONS_REF="${PISHKAN_COMMIT:-main}"
  for helper in common.sh config.sh net.sh; do
    curl -fsSL "https://raw.githubusercontent.com/khajavy8056/Pishkan/${COMMONS_REF}/scripts/lib/${helper}" -o "${TMP_LIB}/${helper}" \
      || { echo "Failed to download install helper (${helper}). Check network connectivity and the pinned ref." >&2; exit 1; }
  done
  # shellcheck source=lib/common.sh
  . "${TMP_LIB}/common.sh"
  # shellcheck source=lib/config.sh
  . "${TMP_LIB}/config.sh"
  # shellcheck source=lib/net.sh
  . "${TMP_LIB}/net.sh"
fi

NODE_MAJOR="${NODE_MAJOR:-22}"

on_error() {
  local exit_code=$?
  journal_step "install" "failed" "line $1, exit code $exit_code"
  render_install_report "${LOG_DIR}/install-report.md" "failed" "${PUBLIC_URL:-}" "${VERSION:-}" 2>/dev/null || true
  err "Install stopped at line $1 with exit code $exit_code."
  err "No data was deleted. See /var/log/pishkan/install.log for details."
  err "Step report: ${LOG_DIR}/install-report.md"
  exit "$exit_code"
}
trap 'on_error $LINENO' ERR

require_root
mkdir -p "$LOG_DIR"

# ---------------------------------------------------------------------------
# Post-success lock (installer v2): once an install has completed, re-running
# the installer is refused unless the operator explicitly unlocks it. Updates
# and re-provisioning go through `pishkan update` / `pishkan provision`, which
# are designed for live systems. This prevents an accidental double-install
# from touching a production box.
# ---------------------------------------------------------------------------
INSTALL_LOCK="${STATE_DIR}/.install-complete"
if [ -f "$INSTALL_LOCK" ] && [ "${PISHKAN_FORCE_INSTALL:-0}" != "1" ]; then
  err "This server is already installed ($(cat "$INSTALL_LOCK" 2>/dev/null))."
  err "To update: sudo pishkan update — to re-apply configuration: sudo pishkan provision"
  err "If you really intend to re-run the installer: PISHKAN_FORCE_INSTALL=1 sudo bash scripts/install.sh"
  exit 0
fi

# Fresh journal for this run (the previous one is kept as .prev for audit).
if [ -f "${LOG_DIR}/install-journal.jsonl" ]; then
  mv "${LOG_DIR}/install-journal.jsonl" "${LOG_DIR}/install-journal.prev.jsonl" 2>/dev/null || true
fi
: >"${LOG_DIR}/install-journal.jsonl"
journal_step "install" "started" "installer v2"

exec > >(tee -a "${LOG_DIR}/install.log") 2>&1

# ---------------------------------------------------------------------------
# 0. Pre-flight checks — abort with an actionable message, never half-install
# ---------------------------------------------------------------------------
heading "Server preflight"

[ -f /etc/os-release ] || die "Unsupported operating system. Ubuntu Server 22.04 or 24.04 LTS is required."
# shellcheck disable=SC1091
. /etc/os-release
if [ "${ID:-}" != "ubuntu" ]; then
  die "This installer supports Ubuntu Server only (current system: ${PRETTY_NAME:-unknown})."
fi
case "${VERSION_ID:-}" in
  22.04|24.04) ok "Operating system: ${PRETTY_NAME}" ;;
  *) die "Ubuntu version must be 22.04 or 24.04 LTS (current: ${VERSION_ID:-unknown})." ;;
esac

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|aarch64) ok "Architecture: $ARCH" ;;
  *) die "Architecture $ARCH is not supported. An x86_64 or aarch64 server is required." ;;
esac

RAM_MB="$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)"
[ "$RAM_MB" -ge 900 ] || die "Not enough server memory (${RAM_MB}MB). At least 1GB RAM is required."
ok "Memory: ${RAM_MB}MB"

AVAILABLE_KB="$(df -Pk /var 2>/dev/null | awk 'NR==2 {print $4}')"
[ -n "$AVAILABLE_KB" ] || die "Could not read disk free space."
if [ "$AVAILABLE_KB" -lt 4000000 ]; then
  die "Not enough disk space ($((AVAILABLE_KB / 1024))MB free). At least 4GB is required."
fi
ok "Disk free: $((AVAILABLE_KB / 1024))MB"
journal_step "preflight" "ok" "RAM=${RAM_MB}MB disk=$((AVAILABLE_KB / 1024))MB arch=${ARCH}"

if [ -f /etc/pishkan/pishkan.env ] && is_installed; then
  warn "A previous installation was found. The installer only fills in what is missing and does not change your data."
  EXISTING_INSTALL=1
else
  EXISTING_INSTALL=0
fi

# ---------------------------------------------------------------------------
# 0b. Deployment configuration — read and validate BEFORE touching the system.
#
# Everything the install writes later (nginx server_name, certificates, CORS,
# cookie flags, the public URL) is derived from deploy.conf. Validating first
# means a typo in the domain aborts on an untouched server instead of halfway
# through, with nginx already pointed at a hostname that does not exist.
# ---------------------------------------------------------------------------
heading "Reading deployment configuration"

CONFIG_FILE_SOURCE=""
if [ -n "${PISHKAN_DEPLOY_CONF:-}" ] && [ -f "${PISHKAN_DEPLOY_CONF}" ]; then
  CONFIG_FILE_SOURCE="$PISHKAN_DEPLOY_CONF"
elif [ -f "${INSTALL_SCRIPT_DIR}/../deploy/deploy.conf" ]; then
  # Running from a checkout: the repo copy is the template.
  CONFIG_FILE_SOURCE="$(cd "${INSTALL_SCRIPT_DIR}/.." && pwd)/deploy/deploy.conf"
elif [ -f "${CONFIG_DIR}/deploy.conf" ]; then
  CONFIG_FILE_SOURCE="${CONFIG_DIR}/deploy.conf"
fi

# No config anywhere: this is a piped install on a fresh server. The whole point
# of the one-command install is that nobody has to clone the repo first, so fetch
# the template ourselves and fill in the two values that cannot be guessed.
if [ -z "$CONFIG_FILE_SOURCE" ]; then
  install -d -m 0750 "$CONFIG_DIR"
  TEMPLATE_URL="https://raw.githubusercontent.com/khajavy8056/Pishkan/${PISHKAN_COMMIT:-main}/deploy/deploy.conf"
  if curl -fsSL --max-time 30 "$TEMPLATE_URL" -o "${CONFIG_DIR}/deploy.conf.tmp"; then
    # A truncated download (captive portal, proxy error page, dropped
    # connection) would otherwise be parsed as a config with no keys and
    # treated as "no domain" — an install that silently skips TLS.
    if grep -q '^DOMAIN=' "${CONFIG_DIR}/deploy.conf.tmp"; then
      mv "${CONFIG_DIR}/deploy.conf.tmp" "${CONFIG_DIR}/deploy.conf"
      chmod 0640 "${CONFIG_DIR}/deploy.conf"
      ok "Configuration template fetched from the repository: ${CONFIG_DIR}/deploy.conf"
      CONFIG_FILE_SOURCE="${CONFIG_DIR}/deploy.conf"
    else
      rm -f "${CONFIG_DIR}/deploy.conf.tmp"
      warn "The downloaded template was invalid; install continues without a domain."
    fi
  fi
fi

if [ -z "$CONFIG_FILE_SOURCE" ]; then
  err "Deployment configuration file not found and fetching the template from the repository also failed."
  err "  Check network connectivity, or create the file manually:"
  err "    sudo mkdir -p ${CONFIG_DIR}"
  err "    sudo nano ${CONFIG_DIR}/deploy.conf   # copy from the repository’s deploy/deploy.conf"
  exit 1
fi

# Ask for the domain only when it was not supplied on the command line and the
# file still holds the example value. Everything else has a safe default.
config_load "$CONFIG_FILE_SOURCE"
CURRENT_DOMAIN="$(config_get DOMAIN)"

needs_domain() {
  case "${1:-}" in
    ''|*example.com*|*example.ir*) return 0 ;;
    *) return 1 ;;
  esac
}

if [ -n "${DOMAIN:-}" ]; then
  config_set DOMAIN "$DOMAIN"
  config_write "$CONFIG_FILE_SOURCE" DOMAIN "$DOMAIN"
elif needs_domain "$CURRENT_DOMAIN"; then
  if [ -t 0 ]; then
    printf '\n'
    printf 'Enter the domain this system will run on\n'
    printf '(e.g. pishkan.example.ir — without https:// and without a path): '
    read -r REPLY_DOMAIN || REPLY_DOMAIN=""
    if [ -n "$REPLY_DOMAIN" ]; then
      config_set DOMAIN "$REPLY_DOMAIN"
      config_write "$CONFIG_FILE_SOURCE" DOMAIN "$REPLY_DOMAIN"
      ok "Domain saved: ${REPLY_DOMAIN}"
    fi
  else
    warn "No domain configured and no interactive input available."
    warn "  The system will be installed IP-only; write the domain in deploy.conf later and run provision."
  fi
fi

config_load "$CONFIG_FILE_SOURCE"

# Same for the ACME address, but only when TLS will actually be requested.
if [ -z "${EMAIL:-}" ] && [ "$(config_get TLS_MODE auto)" = "auto" ] \
   && needs_domain "$(config_get ACME_EMAIL)" ; then
  if [ -t 0 ]; then
    printf 'Email for the HTTPS certificate (ACME address for Lets Encrypt): '
    read -r REPLY_EMAIL || REPLY_EMAIL=""
    if [ -n "$REPLY_EMAIL" ]; then
      config_set ACME_EMAIL "$REPLY_EMAIL"
      config_write "$CONFIG_FILE_SOURCE" ACME_EMAIL "$REPLY_EMAIL"
    fi
  fi
fi
[ -n "${EMAIL:-}" ] && config_set ACME_EMAIL "$EMAIL"

config_load "$CONFIG_FILE_SOURCE"

ok "Configuration read: ${CONFIG_FILE_SOURCE}"

if ! config_validate; then
  config_report
  err ""
  err "Install stopped; nothing on the system was changed. Fix ${CONFIG_FILE_SOURCE}."
  exit 1
fi
config_report

CONFIG_DOMAIN="$(config_get DOMAIN)"
CONFIG_EMAIL="$(config_get ACME_EMAIL)"
CONFIG_TLS_MODE="$(config_get TLS_MODE auto)"
CONFIG_APP_URL="$(config_app_url)"
CONFIG_TLS_HOSTS="$(config_tls_hosts)"
CONFIG_CORS="$(config_cors_origins)"
CONFIG_BLOG_SUB="$(config_blog_subdomain || true)"
CONFIG_TIMEZONE="$(config_get TIMEZONE Asia/Tehran)"

ok "Domain: ${CONFIG_DOMAIN}"
[ -n "$CONFIG_BLOG_SUB" ] && ok "Blog subdomain: ${CONFIG_BLOG_SUB}"
[ -n "$CONFIG_TLS_HOSTS" ] && ok "Certificate covers: ${CONFIG_TLS_HOSTS}"
ok "Public URL: ${CONFIG_APP_URL}"
ok "HTTPS: ${CONFIG_TLS_MODE}"

# Persist the file for later runs (update, provision, rollback all re-read it).
if [ "$CONFIG_FILE_SOURCE" != "${CONFIG_DIR}/deploy.conf" ]; then
  install -d -m 0750 "$CONFIG_DIR"
  install -m 0640 "$CONFIG_FILE_SOURCE" "${CONFIG_DIR}/deploy.conf"
  ok "A copy of the configuration was saved to ${CONFIG_DIR}/deploy.conf."
fi

# DNS pre-flight: report, never block. A fresh server whose DNS has not
# propagated yet must still install; TLS is retried later by `pishkan provision`.
heading "DNS check"
for host in $(config_main_hosts); do
  dns_explain "$host" "$(dns_classify "$host")"
done
if [ -n "$CONFIG_BLOG_SUB" ]; then
  dns_explain "$CONFIG_BLOG_SUB" "$(dns_classify "$CONFIG_BLOG_SUB")"
fi

export DEBIAN_FRONTEND=noninteractive

heading "Installing system prerequisites"
apt-get update -qq
apt-get install -y -qq \
  curl ca-certificates gnupg lsb-release git rsync build-essential openssl python3 \
  postgresql postgresql-contrib nginx certbot python3-certbot-nginx ufw jq >/dev/null
ok "Base packages installed."
journal_step "prerequisites" "ok" "apt packages installed"

node_version_supported() {
  command -v node >/dev/null 2>&1 && node -e 'const [major,minor,patch]=process.versions.node.split(".").map(Number); process.exit(major>22 || (major===22 && (minor>22 || (minor===22 && patch>=2))) ? 0 : 1)' >/dev/null 2>&1
}
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt "$NODE_MAJOR" ] || ! node_version_supported; then
  heading "Installing Node.js ${NODE_MAJOR} (minimum 22.22.2)"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
NODE_VERSION="$(node -v)"
node_version_supported || die "Node.js ${NODE_VERSION} was installed but the minimum supported version is v22.22.2."
ok "Node.js ${NODE_VERSION}"
if ! node --experimental-sqlite -e 'require("node:sqlite")' >/dev/null 2>&1; then
  warn "The node:sqlite module is not available; production uses PostgreSQL."
fi

# ---------------------------------------------------------------------------
# 1. System user and directories. Data directories are never recreated.
# ---------------------------------------------------------------------------
heading "Creating system user and paths"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_ROOT" --shell /usr/sbin/nologin "$APP_USER"
  ok "System user ${APP_USER} created."
else
  ok "System user ${APP_USER} already exists."
fi

install -d -o "$APP_USER" -g "$APP_GROUP" "$APP_ROOT" "$RELEASES_DIR" "$STATE_DIR" "$LOG_DIR"
install -d -o "$APP_USER" -g "$APP_GROUP" -m 0750 "$UPLOAD_DIR"
# Stable home for the customer APK, served read-only by nginx at /downloads/.
install -d -o root -g root -m 0755 "${STATE_DIR}/downloads"
install -d -o root -g "$APP_GROUP" -m 0750 "$BACKUP_DIR" "$CONFIG_DIR"
ensure_api_backup_dir "$BACKUP_DIR" "$APP_USER" "$APP_GROUP" || die "Could not prepare the private API backup directory."
API_BACKUP_DIR="${BACKUP_DIR%/}/app"
ok "Paths are ready."
journal_step "paths" "ok" "user=${APP_USER} dirs ready"

# ---------------------------------------------------------------------------
# 2. Database. CREATE ... IF NOT EXISTS semantics; existing data is kept.
# ---------------------------------------------------------------------------
heading "PostgreSQL database"
systemctl enable --now postgresql >/dev/null 2>&1 || true
DB_PASSWORD="$(read_env_value DB_PASSWORD)"
if [ -z "$DB_PASSWORD" ]; then
  DB_PASSWORD="$(random_password)"
fi

if [ "$(psql_admin "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'")" != "1" ]; then
  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c \
    "CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASSWORD}';" >/dev/null
  ok "Database role ${DB_USER} created."
else
  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c \
    "ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASSWORD}';" >/dev/null
  ok "Password for role ${DB_USER} synchronized."
fi

if [ "$(psql_admin "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'")" != "1" ]; then
  runuser -u postgres -- createdb -O "$DB_USER" "$DB_NAME"
  ok "Database ${DB_NAME} created."
else
  ok "Database ${DB_NAME} already exists (data preserved)."
fi
runuser -u postgres -- psql -v ON_ERROR_STOP=1 -d "$DB_NAME" -c "GRANT ALL ON SCHEMA public TO ${DB_USER};" >/dev/null
journal_step "database" "ok" "PostgreSQL db=${DB_NAME} user=${DB_USER} (data preserved)"

# ---------------------------------------------------------------------------
# 3. Application release
# ---------------------------------------------------------------------------
heading "Fetching the application code"
RELEASE_ID="$(date -u +%Y%m%d%H%M%S)"
RELEASE_DIR="${RELEASES_DIR}/${RELEASE_ID}"

RELEASE_COMMIT=""
if [ "$EXISTING_INSTALL" = "1" ] && [ "${FORCE_REINSTALL:-0}" != "1" ]; then
  log "An installation exists; the current version is kept. To deploy a new version use «pishkan update --ref SHA»."
  RELEASE_DIR="$(current_release)"
  RELEASE_COMMIT="$(cat "${RELEASE_DIR}/.release-commit" 2>/dev/null || true)"
  if ! is_full_commit "$RELEASE_COMMIT"; then RELEASE_COMMIT="$(git -C "$RELEASE_DIR" rev-parse HEAD 2>/dev/null || true)"; fi
else
  if [ -n "${SOURCE_DIR:-}" ] && [ -d "${SOURCE_DIR}/apps/api" ]; then
    SOURCE_COMMIT="$(git -C "$SOURCE_DIR" rev-parse HEAD 2>/dev/null || true)"
    is_full_commit "$SOURCE_COMMIT" || die 'SOURCE_DIR must be a git clone at a specific commit; do not use a history-less copy for production installs.'
    if [ -n "$PISHKAN_COMMIT" ] && [ "${SOURCE_COMMIT,,}" != "${PISHKAN_COMMIT,,}" ]; then
      die 'The commit of SOURCE_DIR does not match the pinned PISHKAN_COMMIT.'
    fi
    rsync -a --exclude node_modules --exclude .git --exclude .data "${SOURCE_DIR}/" "$RELEASE_DIR/"
    RELEASE_COMMIT="$SOURCE_COMMIT"
    ok "Code copied from ${SOURCE_DIR} at commit ${RELEASE_COMMIT}."
  else
    is_full_commit "$PISHKAN_COMMIT" || die 'A production install requires a full 40-character PISHKAN_COMMIT; floating main is not allowed.'
    RELEASE_COMMIT="$(clone_verified_commit "$PISHKAN_COMMIT" "$RELEASE_DIR")"
    ok "Pinned code received at commit ${RELEASE_COMMIT}."
  fi
  printf '%s\n' "$RELEASE_COMMIT" >"${RELEASE_DIR}/.release-commit"
fi

# ---------------------------------------------------------------------------
# 4. Environment file with generated secrets (only created once)
# ---------------------------------------------------------------------------
heading "Environment configuration"
if [ -f "$ENV_FILE" ]; then
  ok "Configuration file exists; only the active commit id is filled in if needed: ${ENV_FILE}"
  sed -i 's|^BOOTSTRAP_ADMIN_NAME=مدیر سامانه$|BOOTSTRAP_ADMIN_NAME="مدیر سامانه"|' "$ENV_FILE" 2>/dev/null || true
else
  APP_ENCRYPTION_KEY="$(random_hex 32)"
  # Derived from deploy.conf — the single source of truth for the domain.
  APP_URL_VALUE="${CONFIG_APP_URL}"
  APP_VERSION_VALUE="$(node -p "require('${RELEASE_DIR}/apps/api/package.json').version" 2>/dev/null || echo 0.0.0)"

  cat >"$ENV_FILE" <<EOF
# Pishkan production configuration — generated $(date -u +%Y-%m-%dT%H:%M:%SZ)
# Secrets in this file grant full access. Keep permissions at 0640 (root:${APP_GROUP}).
NODE_ENV=production
PORT=3000
HOST=127.0.0.1

DB_DRIVER=postgres
DATABASE_URL=postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}
DB_PASSWORD=${DB_PASSWORD}

APP_URL=${APP_URL_VALUE}
API_URL=${APP_URL_VALUE}
# Every origin the app is served from: the main domain plus any sub-domain.
# A mismatch here shows up as a CORS error on the first API call.
CORS_ORIGINS=${CONFIG_CORS}
TRUST_PROXY=$(config_get TRUST_PROXY true)
# HTTPS-only cookies behind TLS. Off only for a plain-HTTP smoke test, where
# the browser would otherwise drop the session cookie on login.
COOKIE_SECURE=$([ "$CONFIG_TLS_MODE" = "off" ] && echo false || echo true)
SESSION_COOKIE=pishkan_session
SESSION_TTL_HOURS=168

APP_ENCRYPTION_KEY=${APP_ENCRYPTION_KEY}

UPLOAD_DIR=${UPLOAD_DIR}
BACKUP_DIR=${API_BACKUP_DIR}

BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_PASSWORD=
BOOTSTRAP_ADMIN_NAME="مدیر سامانه"

LOG_LEVEL=info
LOG_FILE=${LOG_DIR}/api.log
DEMO_MODE=false
APP_VERSION=${APP_VERSION_VALUE}
TZ=${CONFIG_TIMEZONE}
PISHKAN_RELEASE_REF=${RELEASE_COMMIT}
EOF
  chown "root:${APP_GROUP}" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  ok "Configuration file created: ${ENV_FILE}"
fi
# Persist the immutable ref used by this installer. Otherwise the first CLI or
# panel check after installation would forget that the deployment was pinned.
# An omitted value never clears a pin that is already in the environment file.
if [ -n "$PISHKAN_COMMIT" ]; then
  is_full_commit "$PISHKAN_COMMIT" || die 'PISHKAN_COMMIT must be a full 40-character commit SHA.'
  set_env_value PISHKAN_COMMIT "$PISHKAN_COMMIT"
  ok "PISHKAN_COMMIT lock persisted in ${ENV_FILE}."
fi
if is_full_commit "$RELEASE_COMMIT" && [ -n "$ENV_FILE" ] && [ -z "$(read_env_value PISHKAN_RELEASE_REF)" ]; then
  set_env_value PISHKAN_RELEASE_REF "$RELEASE_COMMIT"
fi

# ---------------------------------------------------------------------------
# 5. Build
# ---------------------------------------------------------------------------
if [ "${RELEASE_DIR}" = "$(current_release)" ]; then
  ok "Current version is ready; build step skipped."
else
  heading "Building the system (this can take a few minutes)"
  chown -R "$APP_USER:$APP_GROUP" "$RELEASE_DIR"
  run_as_app "$RELEASE_DIR" npm ci --no-audit --no-fund
  run_as_app "$RELEASE_DIR" npm run build --workspace apps/api
  run_as_app "$RELEASE_DIR" npm run build --workspace apps/web
  ok "Production bundle built."
  journal_step "build" "ok" "api+web production build"
fi

# ---------------------------------------------------------------------------
# 6. Migrations + bootstrap admin
# ---------------------------------------------------------------------------
heading "Running database migrations"
# Migrations are versioned and additive; they never drop customer data.
run_cli_script "$RELEASE_DIR" migrate
ok "Migrations applied."
journal_step "migrations" "ok" "additive migrations applied"

BOOTSTRAP_PASSWORD="$(read_env_value BOOTSTRAP_ADMIN_PASSWORD)"
GENERATED_PASSWORD=""
ADMIN_EXISTS="$(runuser -u postgres -- psql -tAc "SELECT count(*) FROM information_schema.tables WHERE table_name='users'" -d "$DB_NAME" | tr -d ' ')"
if [ "$ADMIN_EXISTS" = "1" ]; then
  ADMIN_COUNT="$(runuser -u postgres -- psql -tAc "SELECT count(*) FROM users WHERE kind='admin'" -d "$DB_NAME" | tr -d ' ')"
else
  ADMIN_COUNT="0"
fi

if [ "${ADMIN_COUNT:-0}" = "0" ]; then
  if [ -z "$BOOTSTRAP_PASSWORD" ]; then
    BOOTSTRAP_PASSWORD="$(random_password)"
    GENERATED_PASSWORD="$BOOTSTRAP_PASSWORD"
    set_env_value BOOTSTRAP_ADMIN_PASSWORD "$BOOTSTRAP_PASSWORD"
  fi
  run_cli_script "$RELEASE_DIR" create-admin
  ok "Super-admin account created."
  journal_step "admin" "ok" "bootstrap admin created (secret not logged)"
else
  ok "Super-admin account already exists (unchanged)."
  journal_step "admin" "skipped" "admin already exists"
fi

# Seed only fills an empty catalogue; it never overwrites admin edits.
if [ "${ADMIN_COUNT:-0}" = "0" ] || [ "${SEED_CATALOG:-0}" = "1" ]; then
  run_cli_script "$RELEASE_DIR" seed --catalog-only \
    || warn "Sample catalogue load did not run; you can seed it later."
fi

# ---------------------------------------------------------------------------
# 7. Release switch (atomic symlink) + service
# ---------------------------------------------------------------------------
if [ "${RELEASE_DIR}" != "$(current_release)" ]; then
  PREVIOUS_TARGET="$(current_release)"
  if [ -n "$PREVIOUS_TARGET" ]; then
    ln -sfn "$PREVIOUS_TARGET" "${APP_ROOT}/previous"
  fi
  ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"
  ok "Active version: $RELEASE_DIR"
fi

heading "systemd service"
install -m 0644 "${CURRENT_LINK}/deploy/systemd/pishkan-api.service" "/etc/systemd/system/${SERVICE_NAME}.service"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"

if wait_for_health 90; then
  ok "API service responded healthy."
  journal_step "service" "ok" "systemd ${SERVICE_NAME} healthy"
else
  err "API service did not respond in time."
  err "Inspect with: journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
  exit 1
fi

# ---------------------------------------------------------------------------
# 8. Nginx — every hostname derived from deploy.conf
#
# The same template is rendered twice: once for HTTP (which must keep serving
# ACME challenges and the app while a certificate is missing) and once for
# HTTPS. Sharing the routing rules is what stops the blog sub-domain and the
# main site from drifting apart.
# ---------------------------------------------------------------------------
heading "Configuring Nginx"

ACME_ROOT="/var/www/letsencrypt"
install -d -m 0755 "${ACME_ROOT}/.well-known/acme-challenge"
install -d -m 0755 /etc/nginx/snippets
install -m 0644 "${CURRENT_LINK}/deploy/nginx/snippets/pishkan-proxy.conf" /etc/nginx/snippets/pishkan-proxy.conf
install -m 0644 "${CURRENT_LINK}/deploy/nginx/snippets/pishkan-static-security.conf" /etc/nginx/snippets/pishkan-static-security.conf
# Seed the maintenance gate (inert) if this is a fresh install.
if [ ! -f /etc/nginx/snippets/pishkan-maintenance.conf ]; then
  install -m 0640 "${CURRENT_LINK}/deploy/nginx/snippets/pishkan-maintenance.conf" /etc/nginx/snippets/pishkan-maintenance.conf
fi

BLOG_HOST="$(config_blog_subdomain || true)"
BLOG_REDIRECT_BLOCK="$(nginx_fragment_blog_redirect "$BLOG_HOST")"

MAIN_HOSTS="$(config_main_hosts)"
NGINX_SERVER_NAME="${MAIN_HOSTS:-_}"
if [ -n "$BLOG_HOST" ]; then
  # One server block answers for both hosts; `/blog*` redirects, everything
  # else is the app. This keeps a single vhost and a single certificate.
  NGINX_SERVER_NAME="${MAIN_HOSTS} ${BLOG_HOST}"
fi

# The renderer lives in lib/config.sh so the installer and `pishkan provision`
# cannot drift. Everything below only decides *what* to render, never how.
render_site() {
  local listen="$1" ssl="$2" redirect="$3" out="$4"
  render_nginx_template \
    "${CURRENT_LINK}/deploy/nginx/pishkan.conf" "$out" \
    "$listen" "$ssl" "$redirect" "$BLOG_REDIRECT_BLOCK" \
    "$NGINX_SERVER_NAME" "$(api_port)" \
    "${CURRENT_LINK}/apps/web/dist" "$ACME_ROOT"
}

# The shared upstream, rate-limit zones and Cloudflare real-ip ranges are
# rendered exactly once, in their own always-enabled file; neither vhost may
# define them (duplicate http-context directives are a hard nginx failure).
render_nginx_template \
  "${CURRENT_LINK}/deploy/nginx/pishkan-shared.conf" "/etc/nginx/sites-available/${APP_NAME}-shared.conf" \
  "" "" "" "" "shared" "$(api_port)" "${CURRENT_LINK}/apps/web/dist" "$ACME_ROOT"
ln -sfn "/etc/nginx/sites-available/${APP_NAME}-shared.conf" "/etc/nginx/sites-enabled/${APP_NAME}-shared.conf"

render_site "$(nginx_fragment_listen_http)" "" "" "/etc/nginx/sites-available/${APP_NAME}.conf"
ln -sfn "/etc/nginx/sites-available/${APP_NAME}.conf" "/etc/nginx/sites-enabled/${APP_NAME}.conf"
rm -f /etc/nginx/sites-enabled/default

if ! nginx -t >/dev/null 2>&1; then
  err "Nginx configuration is invalid. Install stopped; the current service was left untouched."
  err "See the error with: nginx -t"
  exit 1
fi
systemctl reload nginx
ok "Nginx configured and reloaded (${NGINX_SERVER_NAME})."
journal_step "nginx" "ok" "vhost ${NGINX_SERVER_NAME}"

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full' >/dev/null 2>&1 || true
  ok "HTTP/HTTPS ports are open in the firewall."
fi

# ---------------------------------------------------------------------------
# 9. TLS — one certificate covering every hostname
# ---------------------------------------------------------------------------
heading "HTTPS certificate"

if [ "$CONFIG_TLS_MODE" = "off" ]; then
  warn "TLS_MODE=off; the system runs over HTTP."
  warn "To enable later: sudo pishkan provision --tls"
else
  CERT_HOSTS="$(config_tls_hosts)"
  CERT_PRIMARY="$(config_get DOMAIN)"
  CERT_ARGS=()
  for host in $CERT_HOSTS; do CERT_ARGS+=(-d "$host"); done

  log "Requesting certificate for: ${CERT_HOSTS}"
  # --cert-name keeps one renewable lineage. Without it, adding an alias later
  # creates a second certificate that shadows the first, and renewals start
  # failing silently.
  if certbot certonly --nginx --cert-name "$CERT_PRIMARY" \
       "${CERT_ARGS[@]}" \
       --non-interactive --agree-tos --email "$CONFIG_EMAIL" \
       --keep-until-expiring --expand >/dev/null 2>&1; then
    ok "Let's Encrypt certificate issued: ${CERT_HOSTS}"
    journal_step "tls" "ok" "Let's Encrypt cert: ${CERT_HOSTS}"

    render_site "$(nginx_fragment_listen_tls)" \
      "$(nginx_fragment_ssl "$CERT_PRIMARY")" "" \
      "/etc/nginx/sites-available/${APP_NAME}-tls.conf"

    # The :80 vhost keeps serving ACME while redirecting everything else. Using
    # our own redirect instead of `certbot --redirect` matters: certbot rewrites
    # the vhost, and our template would overwrite that rewrite on the next
    # update, silently breaking renewals. The redirect vhost is minimal on
    # purpose (no application locations): a location / in it plus the SPA
    # fallback would be two `location /` blocks and nginx -t would refuse the
    # whole configuration — the update path had exactly this bug.
    render_nginx_template \
      "${CURRENT_LINK}/deploy/nginx/pishkan-http-redirect.conf" \
      "/etc/nginx/sites-available/${APP_NAME}.conf" \
      "$(nginx_fragment_listen_http)" "" "" \
      "$BLOG_REDIRECT_BLOCK" "$NGINX_SERVER_NAME" "$(api_port)" \
      "${CURRENT_LINK}/apps/web/dist" "$ACME_ROOT"

    ln -sfn "/etc/nginx/sites-available/${APP_NAME}-tls.conf" "/etc/nginx/sites-enabled/${APP_NAME}-tls.conf"

    if nginx -t >/dev/null 2>&1; then
      systemctl reload nginx
      ok "HTTPS enabled; HTTP redirects to HTTPS."
    else
      err "The HTTPS block failed validation; falling back to HTTP so the site stays reachable."
      rm -f "/etc/nginx/sites-enabled/${APP_NAME}-tls.conf"
      render_site "$(nginx_fragment_listen_http)" "" "" "/etc/nginx/sites-available/${APP_NAME}.conf"
      nginx -t >/dev/null 2>&1 && systemctl reload nginx
    fi
  else
    warn "Certificate issuance failed."
    warn "  Most common causes: DNS not propagated yet, port 80 closed, or Cloudflare on Flexible."
    warn "  The site works over HTTP. After fixing DNS:"
    warn "    sudo pishkan provision --tls"
  fi
fi

systemctl enable --now certbot.timer >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 10. Timer for scheduled backups
# ---------------------------------------------------------------------------
heading "Setting the time zone"
if [ -n "$CONFIG_TIMEZONE" ] && timedatectl set-timezone "$CONFIG_TIMEZONE" >/dev/null 2>&1; then
  ok "Time zone: ${CONFIG_TIMEZONE}"
else
  warn "Could not set time zone ${CONFIG_TIMEZONE}; the server clock stays on UTC."
fi

heading "Scheduled backups"
install -m 0755 "${CURRENT_LINK}/scripts/pishkan" /usr/local/bin/pishkan

# Dedicated terminal management panel + auto-launch on interactive SSH login.
# The hook is guarded so it never affects non-interactive sessions (the deploy
# workflow's SSH commands, scp, cron) and can be skipped with PISHKAN_NO_PANEL=1.
for tool in pishkan-agent-requests pishkan-agent-shell pishkan-agent-diagnostics pishkan-agent-bootstrap; do
  if [ -f "${CURRENT_LINK}/scripts/${tool}" ]; then
    install -m 0755 "${CURRENT_LINK}/scripts/${tool}" "/usr/local/bin/${tool}"
  fi
done
# Install the CLI, template, and separately socket-activated restricted mail
# helper. The API stays unprivileged; docker-mailserver is provisioned separately.
# See docs/EMAIL-ORGANIZATIONAL-FA.md.
if [ -f "${CURRENT_LINK}/scripts/mail/pishkan-mail" ]; then
  install -m 0755 "${CURRENT_LINK}/scripts/mail/pishkan-mail" /usr/local/bin/pishkan-mail
  install -d -m 0755 /usr/local/share/pishkan
  install -m 0644 "${CURRENT_LINK}/scripts/mail/docker-compose.mail.yml" /usr/local/share/pishkan/docker-compose.mail.yml
  install -m 0644 "${CURRENT_LINK}/scripts/mail/webmail-login.html" /usr/local/share/pishkan/webmail-login.html
  if bash "${CURRENT_LINK}/scripts/mail/install-helper.sh" "${CURRENT_LINK}"; then
    ok "Restricted organizational mail helper installed."
  else
    warn "Mail administration helper could not be started; SMTP and existing mail continue independently."
  fi
fi
if [ -f "${CURRENT_LINK}/scripts/pishkan-panel" ]; then
  install -m 0755 "${CURRENT_LINK}/scripts/pishkan-panel" /usr/local/bin/pishkan-panel
  PANEL_HOOK='# Pishkan management panel (auto-launch on interactive SSH login)
if [ -n "${SSH_CONNECTION:-}" ] && [ -z "${PISHKAN_NO_PANEL:-}" ] && [ -z "${PISHKAN_PANEL_SHOWN:-}" ] && command -v pishkan-panel >/dev/null 2>&1; then
  case "$-" in *i*) export PISHKAN_PANEL_SHOWN=1; pishkan-panel || true ;; esac
fi'
  for pf in /root/.profile /root/.bash_profile; do
    if [ "$pf" = "/root/.bash_profile" ] && [ ! -f "$pf" ]; then continue; fi
    touch "$pf"
    if ! grep -q "PISHKAN_PANEL_SHOWN" "$pf"; then
      printf '\n%s\n' "$PANEL_HOOK" >>"$pf"
    fi
  done
  ok "Terminal management panel installed (opens on SSH login; temporarily disable with PISHKAN_NO_PANEL=1)."
  journal_step "panel" "ok" "pishkan-panel installed + SSH login hook"
fi

# The privilege the admin panel's update button needs, installed once here so the
# office never pastes a sudoers line by hand. Generated next to the binary it
# names, and validated with visudo before it can lock anyone out.
if [ -f "${CURRENT_LINK}/scripts/lib/update-sudoers.sh" ]; then
  # shellcheck source=/dev/null
  . "${CURRENT_LINK}/scripts/lib/update-sudoers.sh"
  install_update_sudoers "$APP_USER" /usr/local/bin/pishkan || warn "Panel update permission was not installed; updates run only via sudo pishkan update."
fi
cat >/etc/systemd/system/pishkan-backup.service <<EOF
[Unit]
Description=Pishkan daily backup
After=network.target postgresql.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/pishkan backup --quiet
EOF
cat >/etc/systemd/system/pishkan-backup.timer <<'EOF'
[Unit]
Description=Run the Pishkan backup every night

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
RandomizedDelaySec=600

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
if [ "$(config_get BACKUP_ENABLED true)" = "true" ]; then
  systemctl enable --now pishkan-backup.timer >/dev/null 2>&1 || true
  ok "Daily backup at 02:30 (${CONFIG_TIMEZONE}) enabled."
  journal_step "backup-timer" "ok" "daily 02:30 ${CONFIG_TIMEZONE}"
else
  warn "BACKUP_ENABLED=false; automatic backups were not installed."
  warn "  Enable with: sudo systemctl enable --now pishkan-backup.timer"
fi

# Log retention (7-day policy): logrotate + journald retention + maintenance timer.
if [ -f "${CURRENT_LINK}/deploy/logrotate/pishkan" ]; then
  install -m 0644 "${CURRENT_LINK}/deploy/logrotate/pishkan" /etc/logrotate.d/pishkan
  ok "Logrotate installed (7-day retention for /var/log/pishkan)."
fi
if [ -f "${CURRENT_LINK}/deploy/journald/pishkan.conf" ]; then
  mkdir -p /etc/systemd/journald.conf.d
  install -m 0644 "${CURRENT_LINK}/deploy/journald/pishkan.conf" /etc/systemd/journald.conf.d/pishkan.conf
  systemctl restart systemd-journald >/dev/null 2>&1 || true
  ok "journald retention policy installed (7 days; global on this server)."
fi
if [ -f "${CURRENT_LINK}/deploy/systemd/pishkan-log-maintenance.service" ]; then
  install -m 0644 "${CURRENT_LINK}/deploy/systemd/pishkan-log-maintenance.service" /etc/systemd/system/pishkan-log-maintenance.service
fi
if [ -f "${CURRENT_LINK}/deploy/systemd/pishkan-log-maintenance.timer" ]; then
  install -m 0644 "${CURRENT_LINK}/deploy/systemd/pishkan-log-maintenance.timer" /etc/systemd/system/pishkan-log-maintenance.timer
  systemctl daemon-reload
  systemctl enable --now pishkan-log-maintenance.timer >/dev/null 2>&1 || true
  ok "Daily log maintenance timer enabled (7-day retention)."
  journal_step "log-maintenance" "ok" "daily log prune + journal vacuum (7d)"
fi

# ---------------------------------------------------------------------------
# 11. Verification — what a user actually cares about
#
# The API health check above ran against 127.0.0.1:3000. Everything that can
# still be wrong at this point involves the path a real browser takes: DNS,
# nginx, TLS, and whether the SPA loads at all. Checking it here means the
# install either confirms itself or names the broken hop, instead of handing
# over a server that only looks finished.
# ---------------------------------------------------------------------------
heading "Final verification"

VERIFY_PROBLEMS=0
if [ -n "$CONFIG_DOMAIN" ]; then
  verify_url "${CONFIG_APP_URL}/" 'id="root"' 'Homepage loads via the domain' \
    || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))

  verify_api_health "${CONFIG_APP_URL}/api/health" 'API is healthy via the domain' \
    || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))

  verify_acme_reachable "$CONFIG_DOMAIN" || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))

  if [ "$CONFIG_TLS_MODE" != "off" ] && [ -f "/etc/letsencrypt/live/${CONFIG_DOMAIN}/fullchain.pem" ]; then
    verify_certificate "$CONFIG_DOMAIN" || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))
  else
    warn "No TLS certificate; HTTPS check skipped. After fixing DNS: sudo pishkan provision --tls"
  fi
else
  SERVER_IP="$(server_public_ip)"
  if [ -n "$SERVER_IP" ]; then
    verify_url "http://${SERVER_IP}/" 'id="root"' 'Homepage loads via the IP' \
      || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))
    verify_api_health "http://${SERVER_IP}/api/health" 'API is healthy via the IP' \
      || VERIFY_PROBLEMS=$((VERIFY_PROBLEMS + 1))
  fi
  warn "No domain configured; the system was installed IP-only. For HTTPS: write the domain in ${CONFIG_DIR}/deploy.conf and run sudo pishkan provision --tls."
fi

if [ "$VERIFY_PROBLEMS" -gt 0 ]; then
  warn "${VERIFY_PROBLEMS} problem(s) in the final verification."
  warn "  Most common causes: DNS not propagated yet (up to a few hours), port 80 closed, or Cloudflare on Flexible."
  warn "  After fixing: sudo pishkan doctor"
else
  ok "All final checks passed."
  journal_step "verification" "ok" "all final checks passed"
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
PUBLIC_URL="$(read_env_value APP_URL)"
[ -n "$PUBLIC_URL" ] || PUBLIC_URL="http://$(hostname -I | awk '{print $1}')"
VERSION="$(read_env_value APP_VERSION)"

heading "Installation completed successfully"
cat <<EOF

  Version:          ${VERSION}
  System URL:       ${PUBLIC_URL}
  Customer sign-in: ${PUBLIC_URL}/login
  Staff sign-in:    ${PUBLIC_URL}/panel
  Service:          systemctl status ${SERVICE_NAME}
  Secrets:          ${ENV_FILE}
  Domain config:    ${CONFIG_DIR}/deploy.conf

  Change domain, subdomain or HTTPS:
    1) Edit ${CONFIG_DIR}/deploy.conf
    2) sudo pishkan provision
    (No reinstall needed; your data is untouched)

  Management commands:
    pishkan status             service status and health
    pishkan doctor             full check: domain, DNS, certificate, database
    pishkan logs -f            live logs
    pishkan update             safe update with rollback
    pishkan update --dry-run   show changes without applying
    pishkan provision          re-apply deploy.conf
    pishkan rollback           roll back to the previous version
    pishkan backup             manual backup
    pishkan restore FILE       restore a backup
    pishkan health             API health check

EOF

if [ -n "$GENERATED_PASSWORD" ]; then
  # SECURITY (installer v2): the initial admin password must NEVER reach
  # install.log or the downloadable report. It goes only to the controlling
  # terminal, or to a root-only 0600 file when there is no tty.
  print_secret_once "Initial super-admin password (username: admin)" "$GENERATED_PASSWORD" "${CONFIG_DIR}/initial-admin-secret.txt"
  unset GENERATED_PASSWORD BOOTSTRAP_PASSWORD
  log "Save this password somewhere safe now, and change it after your first sign-in."
  log "Future recovery: «Settings → Security» or the command pishkan reset-admin"
fi

# ---------------------------------------------------------------------------
# Android connection package (installer v2, §8 prep)
#
# The Flutter app work is deferred, but the installer must still emit the
# connection facts the app will need: final API URL, domain, base URL, the
# essential API paths, API version, auth configuration and live health. No
# secrets are included — the app authenticates per-user at runtime.
# ---------------------------------------------------------------------------
heading "Android connection package"
ANDROID_PKG="${CONFIG_DIR}/android-connection.json"
API_BASE="${PUBLIC_URL}/api"
# Embed the live health response as valid JSON; fall back to an empty object
# if the probe fails or jq is unavailable, so the package is always parseable.
HEALTH_RAW="$(curl -fsS --max-time 5 "$(health_url)" 2>/dev/null || true)"
if command -v jq >/dev/null 2>&1 && printf '%s' "$HEALTH_RAW" | jq -e . >/dev/null 2>&1; then
  HEALTH_JSON="$(printf '%s' "$HEALTH_RAW" | jq -c .)"
else
  HEALTH_JSON='{"status":"unknown","note":"health probe at install time did not return valid JSON"}'
fi
cat >"$ANDROID_PKG" <<EOF
{
  "generatedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "appVersion": "${VERSION}",
  "publicUrl": "${PUBLIC_URL}",
  "domain": "${CONFIG_DOMAIN:-}",
  "apiBaseUrl": "${API_BASE}",
  "apiVersion": "v1",
  "tlsMode": "${CONFIG_TLS_MODE}",
  "essentialPaths": {
    "health": "/api/health",
    "bootstrap": "/api/public/bootstrap",
    "login": "/api/auth/login",
    "loginOtp": "/api/auth/otp/request",
    "me": "/api/auth/me",
    "services": "/api/public/services",
    "requests": "/api/requests",
    "files": "/api/files",
    "notifications": "/api/notifications"
  },
  "auth": {
    "sessionCookie": "pishkan_session",
    "cookieSecure": ${COOKIE_SECURE:-true},
    "otpAudience": "customer",
    "note": "This package contains no passwords or keys; authentication happens at runtime."
  },
  "healthAtInstall": ${HEALTH_JSON}
}
EOF
chmod 0644 "$ANDROID_PKG"
journal_step "android-package" "ok" "${ANDROID_PKG}"
ok "Android connection package created: ${ANDROID_PKG} (no secrets)"

# ---------------------------------------------------------------------------
# Final report + post-success lock (installer v2)
# ---------------------------------------------------------------------------
journal_step "install" "success" "installation completed"
render_install_report "${LOG_DIR}/install-report.md" "success" "$PUBLIC_URL" "$VERSION"
ok "Install report (no secrets): ${LOG_DIR}/install-report.md"

mkdir -p "$STATE_DIR"
printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ) version=${VERSION}" >"$INSTALL_LOCK"
chmod 0644 "$INSTALL_LOCK"
log "The installer is now locked; re-running it requires PISHKAN_FORCE_INSTALL=1."
log "Future updates run via sudo pishkan update."

warn "If you configure the domain or Cloudflare outside this install, see docs/DOMAIN-CLOUDFLARE.md."
warn "SMS sending stays disabled until you enter MeliPayamak credentials in the settings."
