#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — deployment logic checks
#
# The installer and the `pishkan` CLI cannot be run end-to-end without a real
# Ubuntu server, but almost every bug they have had is pure shell logic: a
# config value parsed wrong, a template placeholder that survived the render, a
# domain that should have been rejected. Those are all testable here, in a
# temp directory, with no root, no network and no systemd.
#
# Run:  bash tools/check_deploy.sh
# Exit: 0 when every check passes.
# ---------------------------------------------------------------------------

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
FAILED_NAMES=()

pass() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); printf '  FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '       %s\n' "$2"; }

check() {
  local name="$1"
  shift
  if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi
}

section() { printf '\n%s\n' "$1"; }

# ---------------------------------------------------------------------------
# Load the libraries the same way the installer does.
# ---------------------------------------------------------------------------
CONFIG_DIR="$WORK/etc"
export CONFIG_DIR
mkdir -p "$CONFIG_DIR"

# shellcheck source=../scripts/lib/common.sh
. "$REPO_ROOT/scripts/lib/common.sh"
# shellcheck source=../scripts/lib/config.sh
. "$REPO_ROOT/scripts/lib/config.sh"
# shellcheck source=../scripts/lib/update-sudoers.sh
. "$REPO_ROOT/scripts/lib/update-sudoers.sh"
# shellcheck source=../scripts/lib/net.sh
. "$REPO_ROOT/scripts/lib/net.sh"

# Silence the coloured logging while testing.
log() { :; }
ok() { :; }
warn() { :; }
err() { :; }
die() { return 1; }

# ---------------------------------------------------------------------------
section "backup: executable safety regression tests"
check "CLI backup readback and unsafe uploads" python3 "$REPO_ROOT/tools/checks/test_cli_backup_safety.py"
check "CLI SQLite restore preflight and failure cleanup" python3 "$REPO_ROOT/tools/checks/test_cli_restore_preflight.py"
check "Portable backup authenticated encryption" node --test "$REPO_ROOT/tools/checks/test_backup_crypto.mjs"
check "PostgreSQL connection parsing and secret handling" python3 "$REPO_ROOT/tools/checks/test_pg_connection.py"
check "Read-only site diagnostic snapshot" python3 "$REPO_ROOT/tools/checks/test_site_diagnostics.py"
check "official Android APK version, signature and atomic-publish checks" python3 "$REPO_ROOT/tools/checks/test_sync_android_release.py"
check "Android release APK v1/v2 post-signing and certificate pin" python3 "$REPO_ROOT/tools/checks/test_sign_android_apk_v1.py"
check "Android release APK clears stale JAR-signature metadata safely" python3 "$REPO_ROOT/tools/checks/test_strip_android_apk_v1.py"

section "config: parsing"
# ---------------------------------------------------------------------------

write_conf() {
  local path="$1"
  shift
  printf '%s\n' "$@" >"$path"
}

CONF="$WORK/deploy.conf"
write_conf "$CONF" \
  '# a comment' \
  'DOMAIN=pishkan.test-domain.ir' \
  '' \
  '  ACME_EMAIL = admin@test-domain.ir  ' \
  'BLOG_MODE=inline' \
  'TLS_MODE=auto'

config_load "$CONF"
check "DOMAIN is read" test "$(config_get DOMAIN)" = "pishkan.test-domain.ir"
check "surrounding whitespace is trimmed" test "$(config_get ACME_EMAIL)" = "admin@test-domain.ir"
check "missing key falls back" test "$(config_get NOPE fallback)" = "fallback"
check "comments are not keys" bash -c '! config_is_set a'

# Values that look like shell must never be executed.
write_conf "$CONF" 'DOMAIN=$(whoami)' 'ACME_EMAIL=`id`'
config_load "$CONF"
check "command substitution is left literal" test "$(config_get DOMAIN)" = '$(whoami)'
check "backticks are left literal" test "$(config_get ACME_EMAIL)" = '`id`'

# A value that legitimately contains '#', when not preceded by whitespace.
write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir#frag'
config_load "$CONF"
check "hash inside a value survives" test "$(config_get DOMAIN)" = 'pishkan.test-domain.ir#frag'

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir   # trailing note'
config_load "$CONF"
check "trailing comment is stripped" test "$(config_get DOMAIN)" = 'pishkan.test-domain.ir'

write_conf "$CONF" 'DOMAIN="pishkan.test-domain.ir"'
config_load "$CONF"
check "optional quotes are removed" test "$(config_get DOMAIN)" = 'pishkan.test-domain.ir'

# ---------------------------------------------------------------------------
section "config: validation rejects what would break the install"
# ---------------------------------------------------------------------------

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir'
config_load "$CONF"
check "a clean config validates" config_validate

BAD_DOMAINS=(
  'https://pishkan.test-domain.ir'
  'pishkan.test-domain.ir/'
  'pishkan'
  'pishkan..test-domain.ir'
  'pis hkan.test-domain.ir'
  'pishkan.test-domain.ir:8080'
)
for bad in "${BAD_DOMAINS[@]}"; do
  write_conf "$CONF" "DOMAIN=$bad" 'ACME_EMAIL=admin@test-domain.ir'
  config_load "$CONF"
  if config_validate; then
    fail "rejects bad DOMAIN: '${bad}'"
  else
    pass "rejects bad DOMAIN: '${bad}'"
  fi
done

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=not-an-email'
config_load "$CONF"
check "rejects a malformed ACME_EMAIL" bash -c '! config_validate'

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' 'TLS_MODE=sometimes'
config_load "$CONF"
check "rejects an unknown TLS_MODE" bash -c '! config_validate'

# Flexible SSL is the single most common way this app breaks: session cookies
# are HTTPS-only, so the browser drops them and login loops forever.
write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' \
  'CLOUDFLARE_SSL_MODE=flexible'
config_load "$CONF"
check "rejects Cloudflare flexible SSL" bash -c '! config_validate'

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' \
  'BLOG_MODE=subdomain' 'BLOG_SUBDOMAIN=blog.other-domain.ir'
config_load "$CONF"
check "rejects a blog host outside the main domain" bash -c '! config_validate'

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' \
  'BLOG_MODE=subdomain' 'BLOG_SUBDOMAIN=blog.pishkan.test-domain.ir'
config_load "$CONF"
check "accepts a blog host inside the main domain" config_validate

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' 'KEEP_RELEASES=1'
config_load "$CONF"
check "refuses KEEP_RELEASES below 2" bash -c '! config_validate'

# ---------------------------------------------------------------------------
section "config: derived values"
# ---------------------------------------------------------------------------

write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'DOMAIN_WWW=www.pishkan.test-domain.ir' \
  'ACME_EMAIL=admin@test-domain.ir' 'BLOG_MODE=subdomain' \
  'BLOG_SUBDOMAIN=blog.pishkan.test-domain.ir'
config_load "$CONF"

check "app URL is https from the domain" \
  test "$(config_app_url)" = "https://pishkan.test-domain.ir"
check "main hosts include domain and www" \
  test "$(config_main_hosts)" = "pishkan.test-domain.ir www.pishkan.test-domain.ir"
check "TLS hosts include the blog sub-domain" \
  test "$(config_tls_hosts)" = "pishkan.test-domain.ir www.pishkan.test-domain.ir blog.pishkan.test-domain.ir"
check "CORS lists every origin" \
  test "$(config_cors_origins)" = "https://pishkan.test-domain.ir,https://www.pishkan.test-domain.ir,https://blog.pishkan.test-domain.ir"
check "blog sub-domain is exposed" \
  test "$(config_blog_subdomain)" = "blog.pishkan.test-domain.ir"

# TLS off must downgrade every derived URL, or cookies and CORS disagree with
# what nginx actually serves.
write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' 'TLS_MODE=off'
config_load "$CONF"
check "TLS off yields an http app URL" \
  test "$(config_app_url)" = "http://pishkan.test-domain.ir"
check "TLS off yields http CORS origins" \
  test "$(config_cors_origins)" = "http://pishkan.test-domain.ir"

# Inline mode must not produce a blog host anywhere.
write_conf "$CONF" 'DOMAIN=pishkan.test-domain.ir' 'ACME_EMAIL=admin@test-domain.ir' 'BLOG_MODE=inline'
config_load "$CONF"
check "inline mode has no blog sub-domain" bash -c '! config_blog_subdomain'
check "inline mode keeps CORS to the main origin" \
  test "$(config_cors_origins)" = "https://pishkan.test-domain.ir"

# ---------------------------------------------------------------------------
section "config: stale values from the template"
# ---------------------------------------------------------------------------

# The commonest operator mistake: change DOMAIN, forget DOMAIN_WWW and
# BLOG_SUBDOMAIN. Asking Let's Encrypt for a hostname you do not own fails the
# WHOLE certificate, including the one domain that was correct.
write_conf "$CONF" \
  'DOMAIN=pishkan.mysite.ir' \
  'DOMAIN_WWW=www.pishkan.example.ir' \
  'ACME_EMAIL=ops@mysite.ir'
config_load "$CONF"
config_validate
check "a stale DOMAIN_WWW is dropped, not certified" \
  test "$(config_tls_hosts)" = "pishkan.mysite.ir"

write_conf "$CONF" \
  'DOMAIN=pishkan.mysite.ir' \
  'BLOG_MODE=subdomain' \
  'BLOG_SUBDOMAIN=blog.pishkan.example.ir' \
  'ACME_EMAIL=ops@mysite.ir'
config_load "$CONF"
check "a stale BLOG_SUBDOMAIN is an error, not a silent miss" bash -c '! config_validate'

# A consistent file must be left alone.
write_conf "$CONF" \
  'DOMAIN=pishkan.mysite.ir' \
  'DOMAIN_WWW=www.pishkan.mysite.ir' \
  'BLOG_MODE=subdomain' \
  'BLOG_SUBDOMAIN=blog.pishkan.mysite.ir' \
  'ACME_EMAIL=ops@mysite.ir'
config_load "$CONF"
check "a consistent file validates" config_validate
check "a consistent file certifies all three hosts" \
  test "$(config_tls_hosts)" = "pishkan.mysite.ir www.pishkan.mysite.ir blog.pishkan.mysite.ir"

# ---------------------------------------------------------------------------
section "config: IP-only install (no domain yet)"
# ---------------------------------------------------------------------------

# A fresh server with no DNS must still install. Treating the template's
# example domain as "not set" is what makes one config file work before and
# after DNS is pointed at the box.
write_conf "$CONF" 'DOMAIN=pishkan.example.ir' 'ACME_EMAIL=admin@test-domain.ir'
config_load "$CONF"
check "an example domain validates without error" config_validate
check "an example domain yields no app URL" test -z "$(config_app_url)"
check "an example domain yields no hosts" test -z "$(config_main_hosts)"

write_conf "$CONF" 'DOMAIN=' 'ACME_EMAIL='
config_load "$CONF"
check "an empty domain validates" config_validate
check "an empty domain yields no CORS" test -z "$(config_cors_origins)"

# But a domain that LOOKS real and is malformed must still be rejected, or
# nginx accepts a config that answers to nobody.
write_conf "$CONF" 'DOMAIN=pishkan' 'ACME_EMAIL=admin@test-domain.ir'
config_load "$CONF"
check "a malformed domain is still rejected" bash -c '! config_validate'

# ---------------------------------------------------------------------------
section "config: writing a value back"
# ---------------------------------------------------------------------------

WRITE="$WORK/write.conf"
printf '%s\n' '# header' 'DOMAIN=old.example.ir' 'ACME_EMAIL=admin@test-domain.ir' >"$WRITE"
config_write "$WRITE" 'DOMAIN' 'new.example.ir'
check "existing key is replaced in place" grep -qx 'DOMAIN=new.example.ir' "$WRITE"
check "replaced key keeps the comment header" grep -qx '# header' "$WRITE"
check "other keys are untouched" grep -qx 'ACME_EMAIL=admin@test-domain.ir' "$WRITE"
config_write "$WRITE" 'NEW_KEY' 'value'
check "missing key is appended" grep -qx 'NEW_KEY=value' "$WRITE"
if config_load "$WRITE" && [ "$(config_get NEW_KEY)" = "value" ]; then
  pass "the file still loads after writing"
else
  fail "the file still loads after writing"
fi

# ---------------------------------------------------------------------------
section "nginx: template rendering"
# ---------------------------------------------------------------------------

TEMPLATE="$REPO_ROOT/deploy/nginx/pishkan.conf"

render_into() {
  # Mirrors render_site from install.sh exactly.
  local out="$1" server_name="$2" blog_block="$3" port="$4" web_root="$5" acme="$6" listen="$7"
  local content
  content="$(cat "$TEMPLATE")"
  content="${content//__LISTEN__/$listen}"
  content="${content//__SSL__/}"
  content="${content//__REDIRECT__/}"
  content="${content//__BLOG_REDIRECT__/$blog_block}"
  content="${content//__SERVER_NAME__/$server_name}"
  content="${content//__API_PORT__/$port}"
  content="${content//__WEB_ROOT__/$web_root}"
  content="${content//__ACME_ROOT__/$acme}"
  printf '%s\n' "$content" >"$out"
}

HTTP_OUT="$WORK/http.conf"
render_into "$HTTP_OUT" "pishkan.test-domain.ir www.pishkan.test-domain.ir" "" "3000" \
  "/opt/pishkan/current/apps/web/dist" "/var/www/letsencrypt" \
  "    listen 80;
    listen [::]:80;
"

SHARED_TEMPLATE="${REPO_ROOT}/deploy/nginx/pishkan-shared.conf"
SHARED_OUT="$WORK/pishkan-shared.conf"
render_nginx_template "$SHARED_TEMPLATE" "$SHARED_OUT" \
  "" "" "" "" "shared" 3000 "/srv/app" "/acme"
check "the shared snippet renders with no placeholders left" \
  bash -c "! grep -q '__' '$SHARED_OUT'"
check "the shared snippet defines the upstream exactly once" \
  bash -c "test \"\$(grep -c '^upstream pishkan_api' '$SHARED_OUT')\" -eq 1"
check "the shared snippet defines each rate-limit zone exactly once" \
  bash -c "test \"\$(grep -c '^limit_req_zone' '$SHARED_OUT')\" -eq 2"
check "the shared snippet defines real_ip_header exactly once" \
  bash -c "test \"\$(grep -c '^real_ip_header' '$SHARED_OUT')\" -eq 1"

# Each location with its own add_header must explicitly restore the headers,
# including on old nginx versions that do not support add_header_inherit.
check_static_security_locations() {
  python3 - "$TEMPLATE" <<'PYTEST'
import re, sys
text = open(sys.argv[1]).read()
for loc in ['/downloads/', '/assets/', '= /sw.js', '= /manifest.webmanifest', '= /maintenance.html', '= /maintenance-mode', '/']:
    block = re.search(r'location ' + re.escape(loc) + r' \{([^}]+)\}', text)
    assert block and 'pishkan-static-security.conf' in block.group(1), loc
PYTEST
}
check "all static cache locations include security headers" check_static_security_locations
check_auth_rate_routes() {
  python3 - "$TEMPLATE" <<'PYTEST'
import re, sys
text = open(sys.argv[1]).read()
pattern = re.search(r'location ~ (\^/api/auth/[^ ]+) \{', text).group(1)
for route in ['/api/auth/login', '/api/auth/customer/login', '/api/auth/staff/login', '/api/auth/register', '/api/auth/otp/request', '/api/auth/password/reset', '/api/auth/password/reset-email/request', '/api/auth/mfa/verify', '/api/auth/mfa/recovery/prove']:
    assert re.search(pattern, route), route
for route in ['/api/auth/me', '/api/auth/sessions', '/api/auth/password/change']:
    assert not re.search(pattern, route), route
PYTEST
}
check "edge auth rate limit covers actual login, registration and recovery routes" check_auth_rate_routes

check "static HSTS is conditional on HTTPS" grep -q 'map $scheme $pishkan_static_hsts' "$SHARED_TEMPLATE"
check "static header snippet is installed on update" grep -q 'deploy/nginx/snippets/pishkan-static-security.conf' "$REPO_ROOT/scripts/pishkan"
check "static header snippet is installed on fresh install" grep -q 'deploy/nginx/snippets/pishkan-static-security.conf' "$REPO_ROOT/scripts/install.sh"

check "no placeholder survives the render" \
  bash -c "! grep -q '__[A-Z_]*__' '$HTTP_OUT'"
check "server_name carries every host" \
  grep -q 'server_name pishkan.test-domain.ir www.pishkan.test-domain.ir;' "$HTTP_OUT"
check "API port is substituted in the shared snippet" grep -q 'server 127.0.0.1:3000;' "$SHARED_OUT"
check "web root is substituted" \
  grep -q 'root /opt/pishkan/current/apps/web/dist;' "$HTTP_OUT"
check "ACME root is substituted" grep -q 'root /var/www/letsencrypt;' "$HTTP_OUT"

# ACME must be reachable: the location has to appear BEFORE the SPA fallback,
# otherwise renewals 404 with an HTML body and look like DNS failures.
ACME_LINE="$(grep -n 'location \^~ /.well-known/acme-challenge/' "$HTTP_OUT" | head -1 | cut -d: -f1)"
SPA_LINE="$(grep -n 'location / {' "$HTTP_OUT" | head -1 | cut -d: -f1)"
if [ -n "$ACME_LINE" ] && [ -n "$SPA_LINE" ] && [ "$ACME_LINE" -lt "$SPA_LINE" ]; then
  pass "ACME block precedes the SPA fallback"
else
  fail "ACME block precedes the SPA fallback" "acme=${ACME_LINE:-none} spa=${SPA_LINE:-none}"
fi

# Cloudflare real-IP handling: without it every visitor shares one rate limit.
check "Cloudflare real-IP ranges are trusted" \
  grep -q 'real_ip_header CF-Connecting-IP;' "$SHARED_OUT"
check "a Cloudflare range is present" grep -q '104.16.0.0/13;' "$SHARED_OUT"

BLOG_BLOCK="    location ~ ^/blog(/.*)?\$ {
        return 301 https://blog.pishkan.test-domain.ir\$1;
    }
"
BLOG_OUT="$WORK/http-blog.conf"
render_into "$BLOG_OUT" "pishkan.test-domain.ir blog.pishkan.test-domain.ir" "$BLOG_BLOCK" "3000" \
  "/srv/app" "/var/www/letsencrypt" "    listen 80;
"
check "blog redirect is rendered when the sub-domain is on" \
  grep -q 'return 301 https://blog.pishkan.test-domain.ir' "$BLOG_OUT"
check "the redirect keeps the path" grep -q 'blog.pishkan.test-domain.ir\$1;' "$BLOG_OUT"

INLINE_OUT="$WORK/http-inline.conf"
render_into "$INLINE_OUT" "pishkan.test-domain.ir" "" "3000" "/srv/app" "/acme" "    listen 80;
"
check "no blog redirect in inline mode" \
  bash -c "! grep -q 'return 301 https://blog' '$INLINE_OUT'"

# Braces must balance, or nginx refuses the whole config and the site is down.
open_braces=$(grep -o '{' "$HTTP_OUT" | wc -l)
close_braces=$(grep -o '}' "$HTTP_OUT" | wc -l)
check "braces balance in the rendered config" test "$open_braces" -eq "$close_braces"

# The template must not still reference the removed per-subdomain file.
check "no stale subdomain.conf reference" \
  bash -c "! grep -rq 'subdomain.conf' '$REPO_ROOT/scripts'"

# ---------------------------------------------------------------------------
section "nginx: install and provision render identically"
# ---------------------------------------------------------------------------

# The renderer moved into lib/config.sh precisely because two copies drift.
# This proves both callers go through it and produce the same bytes.
T1="$WORK/from-lib-http.conf"
render_nginx_template "$TEMPLATE" "$T1" \
  "$(nginx_fragment_listen_http)" "" "" \
  "$(nginx_fragment_blog_redirect 'blog.pishkan.test-domain.ir')" \
  "pishkan.test-domain.ir blog.pishkan.test-domain.ir" 3000 "/srv/app" "/acme"

check "the shared renderer emits no placeholder" bash -c "! grep -q '__[A-Z_]*__' '$T1'"
check "the shared renderer writes the listen line" grep -q 'listen 80;' "$T1"
check "the shared renderer writes the server_name" \
  grep -q 'server_name pishkan.test-domain.ir blog.pishkan.test-domain.ir;' "$T1"
check "the blog redirect fragment carries the host" \
  grep -q 'return 301 https://blog.pishkan.test-domain.ir' "$T1"

# TLS fragments: every line the vhost needs must be present, or nginx starts
# but refuses to serve 443.
SSL_FRAG="$(nginx_fragment_ssl 'pishkan.test-domain.ir')"
for needle in 'ssl_certificate ' 'ssl_certificate_key ' 'ssl_protocols' \
              'ssl_stapling on' 'Strict-Transport-Security'; do
  if printf '%s' "$SSL_FRAG" | grep -q "$needle"; then
    pass "ssl fragment contains '${needle}'"
  else
    fail "ssl fragment contains '${needle}'"
  fi
done

if grep -q 'listen 443 ssl' <<<"$(nginx_fragment_listen_tls)"; then
  pass "listen tls mentions 443 ssl"
else
  fail "listen tls mentions 443 ssl"
fi
if nginx_fragment_http_redirect | grep -q 'return 301 https://'; then
  pass "the http redirect points at https"
else
  fail "the http redirect points at https"
fi
check "no blog fragment when no host is given" \
  test -z "$(nginx_fragment_blog_redirect '')"

# The TLS fragment speaks `http2` as a *listen parameter* (`listen 443 ssl
# http2;`), not as a standalone `http2 on;` directive: the latter exists only
# on nginx >= 1.25.1, and a box whose nginx cannot parse it fails `nginx -t`
# for the whole configuration — which is how an entire deployment once lost
# HTTPS and every reload thereafter, silently. Every fragment line must start
# on its own line.
TLS_OUT="$WORK/tls.conf"
render_nginx_template "$TEMPLATE" "$TLS_OUT" \
  "$(nginx_fragment_listen_tls)" "$(nginx_fragment_ssl 'pishkan.test-domain.ir')" "" \
  "" "pishkan.test-domain.ir" 3000 "/srv/app" "/acme"

check "listen 443 carries http2 as a listen parameter" \
  grep -qxE '[[:space:]]*listen 443 ssl http2;' "$TLS_OUT"
check "no standalone 'http2 on;' directive (nginx < 1.25.1 cannot parse it)" \
  bash -c "! grep -qE '^[[:space:]]*http2 on;' '$TLS_OUT'"
check "ssl_certificate starts a line" \
  grep -qxE '[[:space:]]*ssl_certificate[[:space:]]+/etc/letsencrypt/live/pishkan\.test-domain\.ir/fullchain\.pem;' "$TLS_OUT"
# The shared http-context directives (upstream, rate-limit zones, Cloudflare
# real-ip ranges) may exist exactly once per nginx configuration. They live in
# pishkan-shared.conf; the vhost template must never define them.
check "vhost template defines no upstream (the shared file owns it)" \
  bash -c "! grep -q '^upstream pishkan_api' '$TEMPLATE'"
# A provision that rewrites the vhosts without reloading nginx leaves the
# running process on the previous (or no) configuration, and one that fails to
# issue a certificate must keep the TLS vhost that already works.
check "provision validates nginx and reloads it" \
  bash -c "grep -q 'systemctl reload nginx' '$REPO_ROOT/scripts/pishkan' \
    && grep -q 'Nginx reloaded with the new configuration' '$REPO_ROOT/scripts/pishkan'"
check "provision keeps an on-disk certificate when issuance fails" \
  bash -c "grep -q 'An existing certificate is still on disk' '$REPO_ROOT/scripts/pishkan'"
# The template's own description lines mention "ssl_certificate" and the
# redirect, but must stay COMMENTED. A renderer that substitutes inside
# comments turns them into live directives and nginx refuses to start.
check "no uncommented line came from the template's comment block" \
  bash -c "! grep -qE '^[[:space:]]*ssl_certificate / protocol' '$TLS_OUT' && \
           ! grep -qE '^[[:space:]]*:80 → :443' '$TLS_OUT'"
check "the template comment block is still present and commented" \
  grep -qE '^#.*server_name[[:space:]]+every hostname' "$TLS_OUT"

# Neither caller may keep a private copy of the substitution logic.
check "install.sh uses the shared renderer" \
  grep -q 'render_nginx_template' "$REPO_ROOT/scripts/install.sh"
check "the CLI uses the shared renderer" \
  grep -q 'render_nginx_template' "$REPO_ROOT/scripts/pishkan"
check "install.sh has no private placeholder substitution" \
  bash -c "! grep -q '__SERVER_NAME__' '$REPO_ROOT/scripts/install.sh'"
check "the CLI has no private placeholder substitution" \
  bash -c "! grep -q '__SERVER_NAME__' '$REPO_ROOT/scripts/pishkan'"

# ---------------------------------------------------------------------------
section "nginx: the HTTP redirect vhost (TLS deployments)"
# The full application template always ends in its own `location / { try_files
# … /index.html; }`. Splicing a second `location /` (the old redirect fragment)
# into the HTTP render made every TLS provision fail `nginx -t` with «duplicate
# location "/"» and restore its own backup — the site never got its new config.
# ---------------------------------------------------------------------------
REDIRECT_TEMPLATE="$REPO_ROOT/deploy/nginx/pishkan-http-redirect.conf"
RT="$WORK/redirect.conf"
render_nginx_template "$REDIRECT_TEMPLATE" "$RT" \
  "$(nginx_fragment_listen_http)" "" "" \
  "" "omorino.ir" 3000 "/srv/app" "/acme"

check "redirect vhost template exists" test -f "$REDIRECT_TEMPLATE"
check "redirect vhost has exactly one location /" \
  bash -c "[ \$(grep -cE '^[[:space:]]*location / \{' '$RT') -eq 1 ]"
check "redirect vhost answers :80 with a permanent 301 to https" \
  grep -q 'return 301 https://$host$request_uri;' "$RT"
check "redirect vhost keeps the ACME challenge reachable" \
  grep -q 'acme-challenge' "$RT"
check "redirect vhost proxies nothing itself" \
  bash -c "! grep -qE 'proxy_pass|limit_req|upstream' '$RT'"
check "redirect vhost carries no SPA fallback" \
  bash -c "! grep -q 'try_files \$uri \$uri/ /index.html' '$RT'"
check "provision renders the redirect-only vhost when TLS is on" \
  grep -q 'pishkan-http-redirect.conf' "$REPO_ROOT/scripts/pishkan"
check "the installer renders the redirect-only vhost when TLS is on" \
  grep -q 'pishkan-http-redirect.conf' "$REPO_ROOT/scripts/install.sh"

# ---------------------------------------------------------------------------
section "dns: classification without network"
# ---------------------------------------------------------------------------

# The Cloudflare range table is what separates "proxied" from "points elsewhere".
if ipv4_in_cidr "104.16.5.5" "104.16.0.0/13"; then
  pass "Cloudflare CIDR match"
else
  fail "Cloudflare CIDR match"
fi
if ipv4_in_cidr "8.8.8.8" "104.16.0.0/13"; then
  fail "non-Cloudflare IP is excluded"
else
  pass "non-Cloudflare IP is excluded"
fi
if ipv4_in_cidr "172.70.1.1" "172.64.0.0/13"; then
  pass "a second Cloudflare range matches"
else
  fail "a second Cloudflare range matches"
fi

# ---------------------------------------------------------------------------
section "update: release pruning"
# ---------------------------------------------------------------------------

# Reimplemented here because the CLI runs it inline; the contract is what
# matters: keep N directories, always keep `previous`, never touch others.
prune_releases() {
  local releases_dir="$1" keep="$2" keep_extra="$3"
  [ -d "$releases_dir" ] || return 0
  local -a all
  mapfile -t all < <(find "$releases_dir" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort)
  local total=${#all[@]}
  [ "$total" -gt "$keep" ] || return 0
  local remove=$((total - keep))
  local name
  for name in "${all[@]}"; do
    [ "$remove" -gt 0 ] || break
    [ "$name" = "$keep_extra" ] && continue
    rm -rf "${releases_dir:?}/${name}"
    remove=$((remove - 1))
  done
}

REL="$WORK/releases"
mkdir -p "$REL"
for i in 1 2 3 4 5 6 7; do mkdir -p "$REL/2026010${i}000000"; done
prune_releases "$REL" 5 "20260107000000"
remaining=$(find "$REL" -mindepth 1 -maxdepth 1 -type d | wc -l)
check "pruning keeps exactly KEEP_RELEASES" test "$remaining" -eq 5
check "the newest release survives" test -d "$REL/20260107000000"
check "pruning never removes the protected release" test -d "$REL/20260107000000"

REL2="$WORK/releases2"
mkdir -p "$REL2"
for i in 1 2 3; do mkdir -p "$REL2/2026010${i}000000"; done
prune_releases "$REL2" 5 ""
remaining2=$(find "$REL2" -mindepth 1 -maxdepth 1 -type d | wc -l)
check "pruning is a no-op below the limit" test "$remaining2" -eq 3

# A protected release that is also the oldest must still survive.
REL3="$WORK/releases3"
mkdir -p "$REL3"
for i in 1 2 3 4; do mkdir -p "$REL3/2026010${i}000000"; done
prune_releases "$REL3" 2 "20260101000000"
check "an old but protected release survives" test -d "$REL3/20260101000000"

# ---------------------------------------------------------------------------
section "shell: static analysis"
# ---------------------------------------------------------------------------

# ShellCheck catches the class of bug that only shows up at 3am on a customer's
# server: a word-split path, an unquoted glob, a `local x=$(cmd)` that swallows
# the exit code. It is optional so the suite still runs without it, but it is
# wired into CI whenever it is installed.
if command -v shellcheck >/dev/null 2>&1; then
  for script in scripts/install.sh scripts/pishkan scripts/lib/common.sh \
                scripts/lib/config.sh scripts/lib/net.sh tools/check_deploy.sh; do
    if shellcheck -S warning -f gcc "$REPO_ROOT/$script" >"$WORK/sc.txt" 2>&1; then
      pass "shellcheck: ${script}"
    else
      fail "shellcheck: ${script}" "$(head -5 "$WORK/sc.txt")"
    fi
  done
else
  printf '  --   shellcheck not installed; skipped (install: pip install shellcheck-py)\n'
fi

# ---------------------------------------------------------------------------
section "update: rollback safety of migrations"
# ---------------------------------------------------------------------------

# Expand/contract rule: a migration that drops or renames something makes
# `pishkan rollback` a data-loss event. Enforce it mechanically so a future
# contributor cannot merge one by accident.
MIG_DIR="$REPO_ROOT/apps/api/migrations"
# Strip SQL line comments first: a migration whose header says "this renames
# nothing" must not trip the check, and a real statement hidden after a comment
# on the same line must still be caught.
destructive=""
for mig in "$MIG_DIR"/*.sql; do
  [ -f "$mig" ] || continue
  # Migration 065 predates this gate and rebuilds SQLite's constrained
  # `system_logs` table by copying every column before the two swap statements
  # (DROP old table, rename the copy). It is already checksummed/applied on
  # existing installs, so keep that reviewed historical exception explicit;
  # every migration added after it must remain additive and is still scanned.
  if [ "$(basename "$mig")" = "065_logging_enhancements.sql" ]; then
    continue
  fi
  hits="$(sed 's/--.*$//' "$mig" | grep -inE '\b(drop[[:space:]]+(table|column)|rename[[:space:]]+(table|column|to)|truncate[[:space:]]+table|alter[[:space:]]+table[^;]*drop[[:space:]]+column)\b' || true)"
  if [ -n "$hits" ]; then
    destructive="${destructive}${mig}: ${hits}"$'\n'
  fi
done
if [ -z "$destructive" ]; then
  pass "no migration drops, renames or truncates anything"
else
  fail "no migration drops, renames or truncates anything" "$destructive"
fi

migration_count=$(find "$MIG_DIR" -maxdepth 1 -name '*.sql' | wc -l)
if [ "$migration_count" -ge 39 ]; then
  pass "all ${migration_count} migrations are present"
else
  fail "all migrations are present" "found ${migration_count}"
fi

# ---------------------------------------------------------------------------
section "cli: commands that must not change anything"
# ---------------------------------------------------------------------------

# --dry-run is the command an operator runs *before* trusting an update. If it
# writes anything at all, it is worse than not existing.
DRY_BODY="$(sed -n '/^cmd_provision() {/,/^}/p' "$REPO_ROOT/scripts/pishkan")"
# Between the dry-run guard and its `return 0`, nothing may write.
DRY_HEAD="${DRY_BODY%%PROVISION_DRY_RUN*}"

check "provision --dry-run is implemented" \
  bash -c "grep -q 'PROVISION_DRY_RUN' '$REPO_ROOT/scripts/pishkan'"
if printf '%s' "$DRY_HEAD" | grep -qE '(set_env_value|install -m|sed -i|ln -sfn|systemctl restart)'; then
  fail "dry-run is checked before the first write in provision" \
    "a write appears before the PROVISION_DRY_RUN guard"
else
  pass "dry-run is checked before the first write in provision"
fi

UPDATE_BODY="$(sed -n '/^cmd_update() {/,/^}/p' "$REPO_ROOT/scripts/pishkan")"
UPDATE_HEAD="${UPDATE_BODY%%dry_run*}"
check "update --dry-run is implemented" \
  bash -c "grep -q -- '--dry-run' '$REPO_ROOT/scripts/pishkan'"
if printf '%s' "$UPDATE_HEAD" | grep -qE '(npm ci|ln -sfn|systemctl restart)'; then
  fail "update checks dry-run before creating a release directory" \
    "a write appears before the dry_run guard"
else
  pass "update checks dry-run before creating a release directory"
fi

# ---------------------------------------------------------------------------
section "docs: the contract is written down"
# ---------------------------------------------------------------------------

CHECK_DOCS=(
  "docs/DEPLOY.md:deploy.conf"
  "docs/DEPLOY.md:pishkan update"
  "docs/UPDATE.md:pishkan rollback"
  "docs/UPDATING-FOR-DEVELOPERS.md:expand"
)
for entry in "${CHECK_DOCS[@]}"; do
  file="${entry%%:*}"
  needle="${entry#*:}"
  if [ -f "$REPO_ROOT/$file" ] && grep -qi "$needle" "$REPO_ROOT/$file"; then
    pass "$(basename "$file") documents '${needle}'"
  else
    fail "$(basename "$file") documents '${needle}'"
  fi
done

# ---------------------------------------------------------------------------
section "install.sh: references stay valid"
# ---------------------------------------------------------------------------

check "install.sh parses" bash -n "$REPO_ROOT/scripts/install.sh"
check "pishkan CLI parses" bash -n "$REPO_ROOT/scripts/pishkan"
check "config.sh parses" bash -n "$REPO_ROOT/scripts/lib/config.sh"
check "net.sh parses" bash -n "$REPO_ROOT/scripts/lib/net.sh"

# The library is fetched by name over the network during a piped install; a
# file that exists but is not in that list silently half-installs.
for lib in common.sh config.sh net.sh; do
  check "install.sh fetches ${lib}" grep -q "${lib}" "$REPO_ROOT/scripts/install.sh"
done

# Deploy config keys must match what the code reads, both ways.
for key in DOMAIN DOMAIN_WWW ACME_EMAIL DOMAIN_ALIASES BLOG_MODE BLOG_SUBDOMAIN \
           TLS_MODE CLOUDFLARE_SSL_MODE TIMEZONE TRUST_PROXY BACKUP_ENABLED KEEP_RELEASES; do
  if grep -qE "^${key}=" "$REPO_ROOT/deploy/deploy.conf" && grep -rq "config_get ${key}" "$REPO_ROOT/scripts"; then
    pass "config key ${key} is declared and consumed"
  else
    fail "config key ${key} is declared and consumed"
  fi
done

# A placeholder in the template with no substitution is an nginx syntax error
# waiting to happen, and only at install time on a real server.
# `__LISTEN____SSL__` on the same line is one grep hit for two adjacent
# placeholders; split them so each is checked on its own.
TEMPLATE_PLACEHOLDERS="$(sed 's/__LISTEN____SSL__/__LISTEN__ __SSL__/' "$TEMPLATE" \
  | grep -o '__[A-Z_]*__' | sort -u)"
for ph in $TEMPLATE_PLACEHOLDERS; do
  # The renderer lives in lib/config.sh; if a placeholder is not there, the
  # template will ship it verbatim into nginx.conf and break the next reload.
  if grep -q "${ph}" "$REPO_ROOT/scripts/lib/config.sh" \
     || grep -q "${ph}" "$REPO_ROOT/scripts/install.sh"; then
    pass "template placeholder ${ph} is substituted"
  else
    fail "template placeholder ${ph} is substituted"
  fi
done

# ---------------------------------------------------------------------------
# The update path: what the admin panel is allowed to do, and no more.
#
# These are the properties that make "press a button in a browser and root swaps
# the running code" an acceptable thing to ship. They are checked here because
# nothing else can: a sudoers file that is one wildcard too wide still works
# perfectly — it just also lets the web process do anything.
# ---------------------------------------------------------------------------
section "UPDATE  —  the panel's privilege and the CLI it drives"

update_grant() { update_sudoers_content pishkan | grep -v '^#'; }

# The whole rule, compared as a string — the same literal the API's advice prints
# (apps/api/tests/system-update.test.ts pins it from the other side).
grant_is_the_three_allowed_commands() {
  [ "$(update_grant)" = "pishkan ALL=(root) NOPASSWD: /usr/local/bin/pishkan check-update --json, /usr/local/bin/pishkan update --json, /usr/local/bin/pishkan schedule-update --json" ]
}
check "sudoers grant is exactly the three argument-fixed commands" grant_is_the_three_allowed_commands

grant_is_one_rule() { [ "$(update_grant | grep -c .)" -eq 1 ]; }
check "sudoers grant is exactly one rule" grant_is_one_rule

grant_stays_narrow() {
  local args
  args="$(update_grant | sed 's/.*NOPASSWD: //')"
  # Exactly three command specs. No wildcard, arbitrary --ref, or backup bypass
  # may be reachable from a browser.
  [ "$(tr ',' '\n' <<<"$args" | grep -c .)" -eq 3 ] && ! grep -qE '\*|--no-backup|--ref' <<<"$args"
}
check "sudoers grant forbids --ref, --no-backup and wildcards" grant_stays_narrow

# visudo, when the box has it, is the real judge of the file's syntax.
if command -v visudo >/dev/null 2>&1; then
  grant_parses_with_visudo() {
    local tmp; tmp="$(mktemp)"
    update_sudoers_content pishkan >"$tmp"
    visudo -cf "$tmp" >/dev/null 2>&1; local rc=$?
    rm -f "$tmp"; return $rc
  }
  check "generated sudoers file parses with visudo" grant_parses_with_visudo
else
  pass "generated sudoers file parses with visudo (visudo absent here, skipped)"
fi

# The state reporter must call anything looser than the generator's own line
# "wider" — that is the difference between a warning and a silent hole.
state_reports_wider() {
  local dir; dir="$(mktemp -d)"
  printf 'pishkan ALL=(root) NOPASSWD: ALL\n' >"$dir/pishkan-update"
  UPDATE_SUDOERS_PATH="$dir/pishkan-update" update_sudoers_state pishkan /usr/local/bin/pishkan | grep -q '^wider$'
}
check "a NOPASSWD: ALL grant is reported as wider, not accepted" state_reports_wider

state_reports_exact() {
  local dir; dir="$(mktemp -d)"
  update_sudoers_content pishkan >"$dir/pishkan-update"
  UPDATE_SUDOERS_PATH="$dir/pishkan-update" update_sudoers_state pishkan /usr/local/bin/pishkan | grep -q '^exact$'
}
check "the generator's own file is reported as exact" state_reports_exact

state_reports_missing() {
  UPDATE_SUDOERS_PATH="$(mktemp -d)/absent" update_sudoers_state pishkan /usr/local/bin/pishkan | grep -q '^missing$'
}
check "an absent grant is reported as missing" state_reports_missing

pishkan_cli_parses() { bash -n "$REPO_ROOT/scripts/pishkan"; }
check "scripts/pishkan parses" pishkan_cli_parses

pishkan_knows_check_update() { grep -q 'check-update) cmd_check_update' "$REPO_ROOT/scripts/pishkan"; }
check "pishkan dispatches check-update" pishkan_knows_check_update

pishkan_update_accepts_json_flag() {
  # Read into a variable instead of piping awk into `grep -q`: grep exits on the
  # first match and awk dies with SIGPIPE, which pipefail calls a failure —
  # intermittently, which is the worst way for a check to fail.
  local body; body="$(awk '/^cmd_update\(\)/,/^}/' "$REPO_ROOT/scripts/pishkan")"
  grep -q -- '--json) json_out=1' <<<"$body"
}
check "pishkan update accepts the panel's --json flag" pishkan_update_accepts_json_flag

update_checks_apk_without_server_code_change() {
  local body dry_guard same_line sync_line
  body="$(awk '/^cmd_update\(\)/,/^}/' "$REPO_ROOT/scripts/pishkan")"
  dry_guard="$(grep -nF 'if [ "$dry_run" != "1" ] && { [ -z "$ref" ] || is_full_commit "$ref"; }; then' <<<"$body" | head -1 | cut -d: -f1)"
  same_line="$(grep -nF 'if [ "${ref,,}" = "${old_commit,,}" ]; then' <<<"$body" | head -1 | cut -d: -f1)"
  sync_line="$(grep -nF 'sync_android_apk_for_release "$(current_release)"' <<<"$body" | head -1 | cut -d: -f1)"
  [ -n "$dry_guard" ] && [ -n "$same_line" ] && [ -n "$sync_line" ] \
    && [ "$dry_guard" -lt "$sync_line" ] && [ "$sync_line" -lt "$same_line" ] \
    && grep -q 'sync_android_apk_for_release "$CURRENT_LINK"' <<<"$body"
}
check "pishkan update checks for a newer APK even when the server commit is unchanged" update_checks_apk_without_server_code_change

# The panel shows this JSON verbatim, so its shape is part of the contract: either
# a refusal that explains itself, or a payload with all three sections filled.
check_update_json_is_parseable() {
  local out
  out="$(bash "$REPO_ROOT/scripts/pishkan" check-update --json 2>/dev/null)"
  node -e '
    const j = JSON.parse(process.argv[1]);
    if (j.ok === false && typeof j.error === "string") process.exit(0);
    if (j.ok === true && typeof j.available === "boolean" && j.installed && j.target && j.safety) process.exit(0);
    process.exit(1);
  ' "$out"
}
check "check-update answers with parseable JSON on any box" check_update_json_is_parseable

check_update_needs_no_root() {
  local body; body="$(awk '/^cmd_check_update\(\)/,/^}$/' "$REPO_ROOT/scripts/pishkan")"
  ! grep -q 'require_root' <<<"$body"
}
check "check-update runs unprivileged" check_update_needs_no_root

installer_grants_update() { grep -q 'install_update_sudoers' "$REPO_ROOT/scripts/install.sh"; }
check "install.sh installs the update grant" installer_grants_update

provision_refreshes_grant() { grep -q 'install_update_sudoers' "$REPO_ROOT/scripts/pishkan"; }
check "pishkan provision refreshes the grant for older installs" provision_refreshes_grant

# After a swap, APP_VERSION must follow the live release, or `pishkan version` and
# the panel keep reporting whichever number the box was installed with.
update_refreshes_reported_version() {
  local update_body; update_body="$(awk '/^cmd_update\(\)/,/^}/' "$REPO_ROOT/scripts/pishkan")"
  grep -q 'set_env_value APP_VERSION' <<<"$update_body"
}
check "update refreshes APP_VERSION of the live release" update_refreshes_reported_version

update_policy_is_explicit_and_valid() {
  python3 - "$REPO_ROOT/deploy/update-policy.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as source:
    policy = json.load(source)
if not isinstance(policy, dict) or set(policy) != {'mode', 'reason'}:
    raise SystemExit(1)
if policy['mode'] not in ('online', 'maintenance-required'):
    raise SystemExit(1)
if not isinstance(policy['reason'], str) or not policy['reason'].strip() or len(policy['reason'].strip()) > 500:
    raise SystemExit(1)
if any(ord(char) < 32 for char in policy['reason']):
    raise SystemExit(1)
PY
}
check "every release has an explicit, valid online/maintenance policy and reason" update_policy_is_explicit_and_valid

update_fails_closed_on_missing_policy() {
  grep -q 'read_release_update_policy' "$REPO_ROOT/scripts/pishkan" \
    && grep -q 'conservatively requiring maintenance' "$REPO_ROOT/scripts/pishkan"
}
check "missing or malformed update policy defaults to maintenance-required" update_fails_closed_on_missing_policy

builds_and_preflight_precede_maintenance() {
  local build pf gate
  build="$(grep -n 'npm run build --workspace apps/web' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  pf="$(grep -n 'nginx-preflight --from' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  gate="$(grep -n 'PISHKAN_NONINTERACTIVE=1 cmd_maintenance on' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  [ -n "$build" ] && [ -n "$pf" ] && [ -n "$gate" ] \
    && [ "$build" -lt "$gate" ] && [ "$pf" -lt "$gate" ]
}
check "build and nginx preflight run before maintenance can start" builds_and_preflight_precede_maintenance

online_updates_do_not_arm_gate() {
  grep -q 'if \[ "$update_mode" = "maintenance-required" \]; then' <<<"$UPDATE_BODY" \
    && grep -q 'No maintenance gate: this verified release explicitly declares online-safe activation' <<<"$UPDATE_BODY"
}
check "online policy leaves the maintenance gate off" online_updates_do_not_arm_gate

scheduled_update_is_exact_and_pinned() {
  grep -q 'schedule-update) cmd_schedule_update' "$REPO_ROOT/scripts/pishkan" \
    && grep -q 'resolve_remote_branch_commit "$REPO_BRANCH"' <<<"$(awk '/^cmd_schedule_update\(\)/,/^}/' "$REPO_ROOT/scripts/pishkan")" \
    && grep -q 'update --ref "$commit" --json' "$REPO_ROOT/scripts/pishkan"
}
check "scheduled update revalidates and later uses the approved full SHA" scheduled_update_is_exact_and_pinned

scheduled_control_is_outside_api_writable_state() {
  local cli="$REPO_ROOT/scripts/pishkan" api="$REPO_ROOT/apps/api/src/modules/system/update.ts"
  grep -Fq 'update_jobs_dir() { printf '\''%s/update-jobs'\'' "$CONFIG_DIR"; }' "$cli" \
    && grep -Fq 'update_schedule_manifest() { printf '\''%s/update-schedule.json'\'' "$CONFIG_DIR"; }' "$cli" \
    && grep -Fq 'install -d -o root -g "$APP_GROUP" -m 0750 "$BACKUP_DIR" "$CONFIG_DIR"' "$REPO_ROOT/scripts/install.sh" \
    && grep -Fq 'exec 9>"${CONFIG_DIR}/update.lock"' "$cli" \
    && ! grep -Fq 'exec 9>"${STATE_DIR}/update.lock"' "$cli" \
    && grep -Fq 'chown root:"$APP_GROUP" "$jobs_dir"' "$cli" \
    && grep -Fq 'chmod 2750 "$jobs_dir"' "$cli" \
    && grep -Fq "const scheduledJobDir = () => path.join(process.env.PISHKAN_CONFIG_DIR || '/etc/pishkan', 'update-jobs')" "$api" \
    && grep -Fq 'Environment=PISHKAN_CONFIG_DIR=/etc/pishkan' "$REPO_ROOT/deploy/systemd/pishkan-api.service"
}
check "scheduled-update authority is root-owned; API only reads its reports" scheduled_control_is_outside_api_writable_state

panel_update_respects_the_installer_pin() {
  local cli="$REPO_ROOT/scripts/pishkan" installer="$REPO_ROOT/scripts/install.sh" web="$REPO_ROOT/apps/web/src/pages/admin/SystemUpdate.tsx"
  grep -Fq '[ -z "$pinned" ] && is_full_commit "$remote"' "$cli" \
    && grep -Fq 'pishkan_commit_pin()' "$REPO_ROOT/scripts/lib/common.sh" \
    && grep -Fq 'set_env_value PISHKAN_COMMIT "$PISHKAN_COMMIT"' "$installer" \
    && grep -Fq 'The admin-panel update was refused because this installation is pinned.' "$cli" \
    && grep -Fq 'PISHKAN_SCHEDULED_RUN:-0' "$cli" \
    && grep -Fq 'exit 75' "$cli" \
    && grep -Fq '[ "$rc" -eq 75 ]' "$cli" \
    && grep -Fq 'error":"pinned_install' "$cli" \
    && grep -Fq 'if (check.target?.pinnedCommit)' "$REPO_ROOT/apps/api/src/modules/system/update.ts" \
    && grep -Fq 'canApply && !pinned' "$web"
}
check "installer, CLI, timer and panel all enforce the PISHKAN_COMMIT pin" panel_update_respects_the_installer_pin

commit_pin_prefers_the_persisted_release_lock() (
  local temporary file_pin process_pin value
  temporary="$(mktemp)" || return 1
  trap 'rm -f "$temporary"' EXIT
  file_pin=0123456789012345678901234567890123456789
  process_pin=fedcba9876543210fedcba9876543210fedcba98
  printf 'PISHKAN_COMMIT=%s\n' "$file_pin" >"$temporary"
  value="$(ENV_FILE="$temporary" PISHKAN_COMMIT="$process_pin" bash -c '. "$1"; pishkan_commit_pin' _ "$REPO_ROOT/scripts/lib/common.sh")" \
    && [ "$value" = "$file_pin" ] \
    && : >"$temporary" \
    && value="$(ENV_FILE="$temporary" PISHKAN_COMMIT="$process_pin" bash -c '. "$1"; pishkan_commit_pin' _ "$REPO_ROOT/scripts/lib/common.sh")" \
    && [ "$value" = "$process_pin" ]
)
check "persisted PISHKAN_COMMIT wins over process environment" commit_pin_prefers_the_persisted_release_lock

# One version for the whole system is what the update UI compares; the tool that
# enforces it is part of the deploy contract, not an optional extra.
version_scheme_agrees() { python3 "$REPO_ROOT/tools/checks/version_consistency.py" >/dev/null; }
check "one 1.0.x version across system, app and windows" version_scheme_agrees

# ---------------------------------------------------------------------------
section "nginx: the update pre-flight — the failure mode from production"
# `pishkan update` used to discover an nginx config it could not load only
# AFTER the release switch had already happened; the re-apply step then failed
# loudly but left the new code running with the previous configuration. The
# gate below is the same render provision uses, run against the NEW release's
# templates BEFORE anything changes, in validate-only mode.
PB="$REPO_ROOT/scripts/pishkan"
UPDATE_BODY="$(awk '/^cmd_update\(\)/,/^}$/' "$PB")"
GATE_BODY="$(awk '/^apply_nginx_config\(\)/,/^}$/' "$PB")"

check "update runs the nginx pre-flight at all" \
  grep -q 'nginx-preflight --from' <<<"$UPDATE_BODY"

preflight_before_activation() {
  local pf act
  pf="$(grep -n 'nginx-preflight --from' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  act="$(grep -n 'Activating the new version' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  [ -n "$pf" ] && [ -n "$act" ] && [ "$pf" -lt "$act" ]
}
check "the pre-flight runs BEFORE the release switch" preflight_before_activation

pre_provision_before_migration() {
  local pp mig
  pp="$(grep -n 'Closing the API behind the holding page' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  mig="$(grep -n 'Running migrations' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  [ -n "$pp" ] && [ -n "$mig" ] && [ "$pp" -lt "$mig" ]
}
check "the API is closed in nginx before the migration runs" pre_provision_before_migration

pre_provision_stops_before_data() {
  grep -q '"nginx_preapply_failed"' <<<"$UPDATE_BODY"
}
check "a rejected pre-activation render stops the update with a distinct error" \
  pre_provision_stops_before_data

check "the pre-flight is a subprocess of the new release" \
  grep -q 'bash "${new_dir}/scripts/pishkan" nginx-preflight' <<<"$UPDATE_BODY"

check "a rejected pre-flight stops the update with a distinct error" \
  grep -q '"nginx_preflight_failed"' <<<"$UPDATE_BODY"

check "the post-activation re-apply failing fails the update" \
  grep -q '"nginx_reapply_failed"' <<<"$UPDATE_BODY"

fresh_blog_seed_is_transactional_before_activation() {
  local migrate seed activate
  migrate="$(grep -n 'Run database migrations' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  seed="$(grep -nF 'run_cli_script "$new_dir" seed-blog --if-empty' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  activate="$(grep -n 'Activating the new version' <<<"$UPDATE_BODY" | head -1 | cut -d: -f1)"
  [ -n "$migrate" ] && [ -n "$seed" ] && [ -n "$activate" ] \
    && [ "$migrate" -lt "$seed" ] && [ "$seed" -lt "$activate" ] \
    && grep -q 'blog_posts is not empty' "$REPO_ROOT/apps/api/src/modules/blog/seed.ts" \
    && grep -q 'return tx(async () =>' "$REPO_ROOT/apps/api/src/modules/blog/seed.ts"
}
check "fresh blog seed is transactional, empty-only, and precedes release activation" \
  fresh_blog_seed_is_transactional_before_activation

legacy_updater_gets_a_post_update_blog_seed() {
  local body update seed probes
  body="$(awk '/^action_update\(\)/,/^}/' "$REPO_ROOT/scripts/ci/remote-deploy.sh")"
  update="$(grep -nF 'pishkan update --ref "$ref"' <<<"$body" | head -1 | cut -d: -f1)"
  seed="$(grep -nF 'pishkan seed blog --if-empty' <<<"$body" | head -1 | cut -d: -f1)"
  probes="$(grep -nF 'run_seo_probes AFTER' <<<"$body" | head -1 | cut -d: -f1)"
  [ -n "$update" ] && [ -n "$seed" ] && [ -n "$probes" ] \
    && [ "$update" -lt "$seed" ] && [ "$seed" -lt "$probes" ] \
    && grep -q 'Starter blog published if empty' "$PB" \
    && grep -q 'blog ItemList items=' "$REPO_ROOT/scripts/ci/remote-deploy.sh" \
    && grep -q 'Article schema=' "$REPO_ROOT/scripts/ci/remote-deploy.sh"
}
check "deploy retries the empty-only blog seed after update for older installed CLIs" \
  legacy_updater_gets_a_post_update_blog_seed

check "CTA seed failures report safe missing service slugs for diagnosis" \
  grep -q 'CTA validation missing published services' "$REPO_ROOT/apps/api/src/modules/blog/seed.ts"

check "the pre-flight subcommand is dispatched" \
  grep -q 'nginx-preflight) cmd_nginx_preflight' "$PB"

check "provision applies through the shared gate" \
  grep -q 'apply_nginx_config "$nginx_source" apply' "$PB"

check "cross-release provision selects the executing release" \
  python3 "$REPO_ROOT/tools/checks/test_provision_release_source.py"

gate_has_no_acme() {
  ! grep -vE '^[[:space:]]*#' <<<"$GATE_BODY" | grep -q certbot
}
check "the pre-flight never touches ACME" gate_has_no_acme

gate_restores_on_success() {
  local gate_ok_path
  gate_ok_path="$(sed -n '/if \[ "\$mode" = "gate" \]; then/,/^    fi$/p' <<<"$GATE_BODY")"
  grep -q 'nginx_restore_backup' <<<"$gate_ok_path" && grep -q 'return 0' <<<"$gate_ok_path"
}
check "in gate mode the previous files are put back even on success" gate_restores_on_success

gate_restores_on_failure() {
  grep -q 'nginx_restore_backup' <<<"$(sed -n '/^  else$/,$p' <<<"$GATE_BODY")"
}
check "a rejected render is always restored, never left half-applied" gate_restores_on_failure

gate_backs_up_snippets() {
  grep -q 'snippets' <<<"$(sed -n '/cp -a \/etc\/nginx\/sites-enabled/,+5p' "$PB")"
}
check "the proxy snippet is inside the backup/restore round trip" gate_backs_up_snippets

doctor_shows_nginx_error() {
  local body; body="$(awk '/^cmd_doctor\(\)/,/^}$/' "$PB")"
  grep -q 'Nginx configuration is invalid' <<<"$body"
}
check "doctor prints the nginx -t error instead of a bare warning" doctor_shows_nginx_error

# ---------------------------------------------------------------------------
section "holding page & maintenance mode (2026-11 rework)"
MAINT_HTML="$REPO_ROOT/apps/web/public/maintenance.html"
NGINX_TPL="$REPO_ROOT/deploy/nginx/pishkan.conf"
PISHKA_CLI="$REPO_ROOT/scripts/pishkan"
PANEL="$REPO_ROOT/scripts/pishkan-panel"

holding_brand_clean() {
  ! grep -qE 'پیشگام|پیشکان' "$MAINT_HTML" && grep -q 'تک پیشخوان' "$MAINT_HTML"
}
check "the holding page carries «تک پیشخوان» and no trace of «پیشگام»/«پیشکان»" holding_brand_clean

holding_sentence_sane() {
  ! grep -q 'تنگ می‌بندیم' "$MAINT_HTML"
}
check "the meaningless «موتورش ... تنگ می‌بندیم» sentence is gone" holding_sentence_sane

holding_countdown_ltr() {
  grep -qE '\.countdown\{[^}]*direction:[[:space:]]*ltr' "$MAINT_HTML" || grep -A1 '^\.countdown' "$MAINT_HTML" | grep -q 'direction:ltr'
}
check "the countdown is pinned to LTR (days on the left, seconds on the right)" holding_countdown_ltr

holding_cell_order() {
  local d s
  d="$(grep -n 'data-unit="days"' "$MAINT_HTML" | head -1 | cut -d: -f1)"
  s="$(grep -n 'data-unit="seconds"' "$MAINT_HTML" | head -1 | cut -d: -f1)"
  [ -n "$d" ] && [ -n "$s" ] && [ "$d" -lt "$s" ]
}
check "the day cell comes before the second cell in the DOM" holding_cell_order

holding_bypass_key_icon() {
  grep -q 'id="key-fab"' "$MAINT_HTML" && grep -q 'id="key-panel"' "$MAINT_HTML" \
    && grep -A6 'id="key-panel"' "$MAINT_HTML" | grep -q 'type="password"'
}
check "the bypass is a key icon that opens a panel with a password field" holding_bypass_key_icon

holding_bypass_no_hints() {
  ! grep -qE 'کد بررسی|کد عبور مدیر|اگر کد درست باشد|دسترسی مدیر|bypass-label|class="hint"' "$MAINT_HTML"
}
check "there is zero explanatory text around the bypass entry" holding_bypass_no_hints

holding_chat_panel() {
  grep -q 'id="chat-fab"' "$MAINT_HTML" && grep -q 'id="chat-panel"' "$MAINT_HTML" \
    && grep -q '/api/maintenance-chat/chats' "$MAINT_HTML"
}
check "the holding page keeps the chat implementation present but disabled" holding_chat_panel

holding_until_token_present() {
  grep -q "window.__PISHKAN_MAINTENANCE_UNTIL = '/\*__UNTIL_ISO__\*/';" "$MAINT_HTML"
}
check "the release copy keeps the countdown placeholder token for maintenance on to stamp" holding_until_token_present

holding_auto_probe() {
  grep -q 'pishkan:auto-probe' "$MAINT_HTML" \
    && grep -q "fetch('/maintenance-mode'" "$MAINT_HTML" \
    && grep -q 'location.reload()' "$MAINT_HTML"
}
check "the holding page auto-reloads into the site once the gate disarms (countdown-zero contract)" holding_auto_probe

cli_arms_auto_off() {
  grep -q 'maintenance_schedule_auto_off()' "$PISHKA_CLI" \
    && grep -q 'maintenance_schedule_auto_off "$until_iso"' "$PISHKA_CLI" \
    && grep -q 'maintenance auto-off "$3"' "$PISHKA_CLI" \
    && grep -q 'maintenance_reconcile_auto_off()' "$PISHKA_CLI" \
    && grep -q "sed -n 's/\^UNTIL=//p'" "$PISHKA_CLI"
}
check "arming maintenance schedules its own auto-off for the countdown deadline" cli_arms_auto_off
maintenance_timer_releases_the_update_lock() {
  # The auto-off timer is spawned while `pishkan update` holds its flock on fd 9;
  # the background child must close that fd or the lock is held for the entire
  # countdown and the next update is refused with "Another Pishkan update is
  # already running".
  grep -q 'exec 9>&- 2>/dev/null; sleep' "$PISHKA_CLI" \
    && grep -q '</dev/null 9>&- &' "$PISHKA_CLI"
}
check "the maintenance auto-off timer does not inherit the update lock" maintenance_timer_releases_the_update_lock

maintenance_preopen_diagnostics() {
  grep -q 'maintenance_preopen_guard()' "$PISHKA_CLI" \
    && grep -q '"${CURRENT_LINK}/scripts/pishkan" doctor' "$PISHKA_CLI" \
    && grep -q "date -u -d '+60 minutes'" "$PISHKA_CLI" \
    && grep -q 'maintenance_schedule_auto_off "$next_until"' "$PISHKA_CLI" \
    && grep -q 'maintenance_preopen_guard || return 1' "$PISHKA_CLI"
}
check "the gate runs option-2 diagnostics before opening and extends one hour on failure" maintenance_preopen_diagnostics

doctor_checks_all_configured_hosts() {
  grep -q 'for configured_host in $(config_main_hosts)' "$PISHKA_CLI" \
    && grep -q 'Homepage loads via ${configured_host}' "$PISHKA_CLI" \
    && grep -q 'API is healthy via ${configured_host}' "$PISHKA_CLI"
}
check "doctor tests DOMAIN_WWW and DOMAIN_ALIASES, not only DOMAIN" doctor_checks_all_configured_hosts

webmail_is_https_and_loopback_only() {
  local compose="$REPO_ROOT/scripts/mail/docker-compose.mail.yml"
  local mail_cli="$REPO_ROOT/scripts/mail/pishkan-mail"
  grep -q 'roundcube/roundcubemail:1.6.x-apache' "$compose" \
    && grep -q '127.0.0.1:8081:80' "$compose" \
    && grep -q 'webmail-db:' "$compose" \
    && grep -Fq 'ROUNDCUBEMAIL_DEFAULT_HOST: ssl://${MAIL_HOSTNAME}.${MAIL_DOMAIN}' "$compose" \
    && grep -Fq 'ROUNDCUBEMAIL_SMTP_SERVER: tls://${MAIL_HOSTNAME}.${MAIL_DOMAIN}' "$compose" \
    && grep -Fq -- '- ${MAIL_HOSTNAME}.${MAIL_DOMAIN}' "$compose" \
    && grep -q 'webmail_vhost_apply()' "$mail_cli" \
    && grep -q 'certbot certonly --webroot' "$mail_cli" \
    && grep -q 'install -m 0755 "${CURRENT_LINK}/scripts/mail/pishkan-mail" /usr/local/bin/pishkan-mail' "$PISHKA_CLI"
}
check "organizational webmail has a TLS vhost, loopback-only Roundcube and update delivery" webmail_is_https_and_loopback_only

api_shutdown_waits_for_drain() {
  local server="$REPO_ROOT/apps/api/src/index.ts"
  grep -q '^TimeoutStopSec=infinity' "$REPO_ROOT/deploy/systemd/pishkan-api.service" \
    && grep -q 'closeServerAfterDrain(server, requestDrain)' "$server" \
    && grep -q 'trackActiveRequests(server)' "$server" \
    && ! grep -q 'server.closeAllConnections' "$server" \
    && ! grep -q 'setTimeout(() => process.exit(1), 10_000)' "$server"
}
check "API restart waits for tracked requests with no forced termination deadline" api_shutdown_waits_for_drain

mail_helper_is_restricted_and_delivered() {
  local socket="$REPO_ROOT/deploy/systemd/pishkan-mail-helper.socket"
  local helper="$REPO_ROOT/scripts/mail/pishkan-mail-helper.py"
  grep -q '^NoNewPrivileges=true' "$REPO_ROOT/deploy/systemd/pishkan-api.service" \
    && grep -q '^SocketGroup=pishkan' "$socket" \
    && grep -q '^SocketMode=0660' "$socket" \
    && grep -q 'SO_PEERCRED' "$helper" \
    && grep -q 'mail/install-helper.sh' "$PISHKA_CLI" \
    && grep -q 'mail/install-helper.sh' "$REPO_ROOT/scripts/install.sh"
}
check "mailbox helper is socket-restricted and delivered without relaxing API hardening" mail_helper_is_restricted_and_delivered

worker_does_not_precache_internal_maintenance() {
  grep -Fq "globIgnores: ['**/maintenance.html']" "$REPO_ROOT/apps/web/vite.config.ts" \
    && grep -Fq 'scripts/check-worker-build.mjs' "$REPO_ROOT/apps/web/package.json"
}
check "generated service worker excludes the nginx internal maintenance page" worker_does_not_precache_internal_maintenance

dkim_reuses_existing_public_key() {
  local mail_cli="$REPO_ROOT/scripts/mail/pishkan-mail"
  grep -q 'find_dkim_dns_file()' "$mail_cli" \
    && grep -q '\.public.dns.txt' "$mail_cli" \
    && grep -q 'Using the existing DKIM key' "$mail_cli" \
    && grep -q 'no key was overwritten' "$mail_cli"
}
check "mail install reuses the existing Rspamd DKIM public record without overwriting keys" dkim_reuses_existing_public_key

nginx_spa_shell_no_store() {
  sed -n '/^    # SPA fallback/,/^    }/p' "$NGINX_TPL" | grep -q 'Cache-Control "no-store"'
}
check "the SPA HTML shell is served no-store so cached browsers cannot skip the gate" nginx_spa_shell_no_store

# The server-side meta injection (title, description, canonical, JSON-LD) only
# runs in the API; nginx's static `try_files … /index.html` served the raw
# shell to every crawler. Non-file SPA routes are handed to the API through a
# named location that repeats the static headers and no-store cache rule.
nginx_spa_routes_hit_the_api() {
  sed -n '/^    location \/ {/,/^    }/p' "$NGINX_TPL" | grep -q 'try_files \$uri @spa' \
    && sed -n '/^    location @spa {/,/^    }/p' "$NGINX_TPL" | grep -q 'pishkan-static-security.conf' \
    && sed -n '/^    location @spa {/,/^    }/p' "$NGINX_TPL" | grep -q 'Cache-Control "no-store"' \
    && sed -n '/^    location @spa {/,/^    }/p' "$NGINX_TPL" | grep -q 'proxy_pass http://pishkan_api;' \
    && sed -n '/^    location @spa {/,/^    }/p' "$NGINX_TPL" | grep -q 'pishkan-proxy.conf' \
    && ! grep -q 'try_files $uri $uri/ /index.html' "$NGINX_TPL"
}
check "SPA routes without a static file are proxied to the API for server-side meta injection" nginx_spa_routes_hit_the_api

nginx_holding_page_clears_site_cache() {
  sed -n '/^    location = \/maintenance.html {/,/^    }/p' "$NGINX_TPL" | grep -q 'Clear-Site-Data "cache"'
}
check "the holding page asks browsers to drop their caches on every visit" nginx_holding_page_clears_site_cache

# Messaging is deferred to a later release; maintenance mode is absolutely
# exclusive — no dedicated ungated location may exist for the chat API.
nginx_chat_not_dedicated() {
  ! grep -q '^    location /api/maintenance-chat/ {' "$NGINX_TPL"
}
check "the maintenance-chat API is NOT dedicated-open; it falls under the maintenance gate" nginx_chat_not_dedicated

holding_chat_is_deferred() {
  grep -q 'var CHAT_ENABLED = false;' "$MAINT_HTML"
}
check "the holding page ships the chat code but keeps it disabled (deferred to a later release)" holding_chat_is_deferred

cli_accepts_minutes() {
  grep -q -- '--minutes' "$PISHKA_CLI" && grep -q '\-\-minutes must be at least 1' "$PISHKA_CLI"
}
check "pishkan maintenance on sets the countdown in minutes" cli_accepts_minutes

cli_minutes_interactive() {
  grep -q 'Duration of the update in minutes' "$PISHKA_CLI"
}
check "interactive activation asks for the duration in minutes (like the code)" cli_minutes_interactive

cli_hours_deprecated() {
  grep -q 'hours \* 60' "$PISHKA_CLI"
}
check "--hours still works as a deprecated alias (hours*60)" cli_hours_deprecated

update_auto_arm_uses_minutes() {
  grep -q -- '--minutes 60' "$PISHKA_CLI" && ! grep -q -- '--hours 1' "$PISHKA_CLI"
}
check "pishkan update auto-arms the gate with a minutes countdown" update_auto_arm_uses_minutes

panel_asks_minutes() {
  grep -q -- '--minutes' "$PANEL" && ! grep -q -- '--hours' "$PANEL"
}
check "the SSH panel asks for minutes, not hours" panel_asks_minutes

api_mounts_maintenance_chat() {
  grep -q "maintenanceChatRouter" "$REPO_ROOT/apps/api/src/http/app.ts"
}
check "the API mounts /api/maintenance-chat" api_mounts_maintenance_chat

migration_050_present() {
  grep -q 'maintenance_chats' "$REPO_ROOT/apps/api/migrations/050_maintenance_chat.sql" \
    && grep -q 'maintenance_chat_messages' "$REPO_ROOT/apps/api/migrations/050_maintenance_chat.sql"
}
check "migration 050 creates the anonymous chat tables" migration_050_present

chat_staff_route_guarded() {
  grep -q "maintenanceChatRouter.get('/staff/chats', requireAuth" "$REPO_ROOT/apps/api/src/routes/maintenance-chat.ts"
}
check "the staff side of the chat requires authentication" chat_staff_route_guarded

chat_staff_side_in_panel() {
  grep -q "MaintenanceChatInbox" "$REPO_ROOT/apps/web/src/pages/support/Support.tsx"
}
check "the support page carries the staff inbox for maintenance chats" chat_staff_side_in_panel


nginx_downloads_gated() {
  local block
  block="$(sed -n '/^    location \/downloads\/ {/,/^    }/p' "$NGINX_TPL")"
  grep -q 'alias /var/lib/pishkan/downloads/' <<<"$block" \
    && grep -q 'pishkan-maintenance.conf' <<<"$block" \
    && grep -q 'application/vnd.android.package-archive' <<<"$block" \
    && grep -Fq 'location ~ ^/downloads/\.' "$NGINX_TPL" \
    && grep -q 'Cache-Control "no-store, no-cache, must-revalidate"' <<<"$block" \
    && ! grep -q 'immutable' <<<"$block"
}
check "the fixed APK download is served from the stable dir without stale caching and stays behind the maintenance gate" nginx_downloads_gated

termux_apk_uploader_contract() {
  local script="$REPO_ROOT/scripts/termux-upload-android-apk.sh"
  local verifier="$REPO_ROOT/scripts/lib/sync_android_release.py"
  [[ -f "$script" ]] \
    && grep -q 'storage/downloads/appAndroid' "$script" \
    && grep -q -- '--info=progress2' "$script" \
    && grep -q 'sha256sum' "$script" \
    && grep -q '/var/lib/pishkan/downloads' "$script" \
    && grep -q -- '--local-apk' "$script" \
    && grep -q 'verify_official_apk' "$verifier" \
    && grep -q 'os.replace(temp_apk, apk_path)' "$verifier"
}
check "the Termux uploader selects, verifies the official signature/version and atomically publishes the phone APK" termux_apk_uploader_contract

android_release_workflow_contract() {
  local workflow="$REPO_ROOT/.github/workflows/android.yml"
  local v1_signer="$REPO_ROOT/scripts/sign_android_apk_v1.sh"
  cmp -s "$workflow" "$REPO_ROOT/apps/mobile/ci/android.workflow.yml" \
    && grep -q '^      publish_server_apk:' "$workflow" \
    && grep -q 'type: boolean' "$workflow" \
    && grep -q 'sign_android_apk_v1.sh' "$workflow" \
    && grep -q 'android/release-signing-cert.sha256' "$workflow" \
    && grep -q 'strip_android_apk_v1.py' "$v1_signer" \
    && grep -q 'jarsigner' "$v1_signer" \
    && grep -q -- '-signedjar' "$v1_signer" \
    && grep -q -- '--min-sdk-version 21' "$v1_signer" \
    && grep -q -- '--v1-signing-enabled true' "$v1_signer" \
    && grep -q -- '--v2-signing-enabled true' "$v1_signer" \
    && grep -q -- '-verify -certs' "$v1_signer" \
    && grep -q "after jarsigner" "$v1_signer" \
    && grep -q "after zipalign" "$v1_signer" \
    && grep -q -- '--v3-signing-enabled false' "$v1_signer" \
    && grep -q 'certificate SHA-256 digest:' "$v1_signer" \
    && grep -q 'pinned official key' "$v1_signer" \
    && grep -q 'verify --verbose --print-certs --min-sdk-version 21' "$workflow" \
    && grep -q 'Verified using v1 scheme (JAR signing): true' "$workflow" \
    && grep -q 'v1SigningEnabled true' "$REPO_ROOT/apps/mobile/android/app/build.gradle" \
    && grep -q 'pishkan-android-server.zip' "$workflow" \
    && grep -q 'GITHUB_WORKSPACE/apps/mobile/pubspec.yaml' "$workflow" \
    && grep -q -- '--clobber' "$workflow"
}
check "the Android workflow publishes only a checked, replaceable server APK bundle" android_release_workflow_contract

# ---------------------------------------------------------------------------
# France → Iran migration tooling
#
# The migration adds a second, separate workflow. These checks keep the two from
# bleeding into each other: the France deploy must keep working exactly as it
# did, the migration must stay manual and gated, and the sensitive parts (the
# agent's destructive paths, the state publisher) must keep their guards.
# ---------------------------------------------------------------------------
MIG_REMOTE="$REPO_ROOT/scripts/migration/remote/pishkan-migrate-remote.sh"
MIG_RUNNER="$REPO_ROOT/scripts/migration/lib/runner.sh"
MIG_PHASES="$REPO_ROOT/scripts/migration/copy-run.sh"
MIG_STATE="$REPO_ROOT/scripts/migration/lib/migration-state.py"
MIG_PUBLISH="$REPO_ROOT/scripts/migration/publish-state.sh"
MIG_WORKFLOW="$REPO_ROOT/.github/workflows/copy-to-iran.yml"

migration_files_exist() {
  [ -s "$MIG_REMOTE" ] && [ -s "$MIG_RUNNER" ] && [ -s "$MIG_PHASES" ] \
    && [ -s "$MIG_STATE" ] && [ -s "$MIG_PUBLISH" ] && [ -s "$MIG_WORKFLOW" ]
}
check "the migration tooling is present (agent, runner, phases, state, publisher, workflow)" migration_files_exist

migration_scripts_parse() {
  local f ok=0
  for f in "$MIG_REMOTE" "$MIG_RUNNER" "$MIG_PHASES" "$MIG_PUBLISH"; do
    bash -n "$f" || ok=1
  done
  python3 -m py_compile "$MIG_STATE" || ok=1
  return "$ok"
}
check "every migration script parses" migration_scripts_parse

migration_is_manual_only() {
  [ "$(grep -c '^on:' "$MIG_WORKFLOW")" = "1" ] \
    && grep -q '^  workflow_dispatch:' "$MIG_WORKFLOW" \
    && ! grep -qE '^  (push|pull_request|schedule|release):' "$MIG_WORKFLOW"
}
check "the migration workflow can only be started by hand" migration_is_manual_only

migration_does_not_touch_france_deploy() {
  ! grep -q 'copy-to-iran\|migration/copy-run' "$REPO_ROOT/.github/workflows/deploy.yml" \
    && grep -q 'target:' "$REPO_ROOT/.github/workflows/deploy.yml" \
    && grep -q 'server2' "$REPO_ROOT/.github/workflows/deploy.yml"
}
check "deploy.yml is untouched and still handles both servers" migration_does_not_touch_france_deploy

migration_uses_the_existing_secrets() {
  local w="$MIG_WORKFLOW" n
  for n in VPS_HOST VPS_USER VPS_PORT VPS_SSH_KEY VPS_HOST_KEY \
           VPS_HOST2 VPS_USER2 VPS_PORT2 VPS_SSH_KEY2 VPS_HOST_KEY2; do
    grep -q "secrets\.${n} " "$w" || grep -q "secrets\.${n}$" "$w" || return 1
  done
  # ... and no invented secret name.
  [ "$(grep -oE 'secrets\.[A-Z0-9_]+' "$w" | sort -u | wc -l)" = "10" ]
}
check "the workflow reads exactly the ten existing secrets" migration_uses_the_existing_secrets

migration_never_prints_secrets() {
  ! grep -nE '(echo|printf|say|mig_log)[^\n]*(VPS_SSH_KEY|VPS_HOST_KEY|SSH_KEY2|HOST_KEY2)' \
      "$MIG_WORKFLOW" "$MIG_PHASES" "$MIG_RUNNER" "$MIG_PUBLISH" >/dev/null 2>&1
}
check "no step echoes key material" migration_never_prints_secrets

migration_needs_the_pinned_host_key() {
  grep -q 'StrictHostKeyChecking=yes' "$MIG_RUNNER" \
    && grep -q 'IdentitiesOnly=yes' "$MIG_RUNNER" \
    && grep -q 'known_hosts' "$MIG_RUNNER" \
    && ! grep -q 'StrictHostKeyChecking=no\|UserKnownHostsFile=/dev/null' "$MIG_RUNNER"
}
check "SSH pins host keys and never falls back to trust-on-first-use" migration_needs_the_pinned_host_key

migration_gates_every_write() {
  local phase
  awk '/^phase_prepare\(\)/,/^}/' "$MIG_PHASES" | grep -q 'require_confirm COPY' || return 1
  # These four are also run from inside sync, so they accept either approval.
  for phase in backup transfer restore test_mode; do
    awk "/^phase_${phase}\\(\\)/,/^}/" "$MIG_PHASES" | grep -q 'require_confirm_any .* COPY SYNC' || return 1
  done
  awk '/^phase_sync\(\)/,/^}/' "$MIG_PHASES" | grep -q 'require_confirm SYNC' || return 1
  awk '/^phase_activate\(\)/,/^}/' "$MIG_PHASES" | grep -q 'require_confirm ACTIVATE' || return 1
  awk '/^phase_rollback\(\)/,/^}/' "$MIG_PHASES" | grep -q 'require_confirm "ROLLBACK-' || return 1
  # Read-only phases must not carry a gate at all (so `auto` never blocks).
  for phase in preflight inventory assess validate dns-check verify status diagnose; do
    awk "/^phase_${phase//-/_}\\(\\)/,/^}/" "$MIG_PHASES" | grep -q 'require_confirm' && return 1
  done
  return 0
}
check "write phases are gated and read-only phases are not" migration_gates_every_write

migration_agent_fails_closed() {
  # exit 3 on every refusal, root required for every write, an existing
  # destination database needs explicit approval, and nothing on the source is
  # ever removed.
  grep -q 'EXIT_FAIL_CLOSED=3' "$MIG_REMOTE" \
    && grep -q 'PISHKAN_ALLOW_EXISTING_DATA' "$MIG_REMOTE" \
    && grep -q 'require_root' "$MIG_REMOTE" \
    && grep -q 'pishkan restore' "$MIG_REMOTE" \
    && ! grep -qE 'rm -rf .*(uploads|UPLOAD_DIR)' "$MIG_REMOTE"
}
check "the agent refuses to proceed unprivileged and never deletes the source data" migration_agent_fails_closed

migration_keeps_the_app_key() {
  # The encryption key must travel with the backup, never be regenerated, or
  # every encrypted field and private document on the destination becomes
  # unreadable. The key is inside the encrypted recovery file that `pishkan
  # restore --recovery-file` applies, and pishkan.env travels in the extra
  # bundle; neither script may ever invent a key.
  grep -q -- '--recovery-file' "$MIG_REMOTE" \
    && grep -q 'pishkan.env' "$MIG_REMOTE" \
    && ! grep -qE 'openssl rand.*(APP_)?ENCRYPTION_KEY' "$MIG_REMOTE" "$MIG_PHASES" "$MIG_RUNNER"
}
check "the migration carries the application key instead of generating one" migration_keeps_the_app_key

migration_state_is_private() {
  grep -q '0o600' "$MIG_STATE" && grep -q 'os.replace' "$MIG_STATE"
}
check "the state document is written atomically and privately" migration_state_is_private

migration_publisher_refuses_credentials() {
  grep -q 'PRIVATE KEY' "$MIG_PUBLISH" && grep -qF 'postgres(ql)?://' "$MIG_PUBLISH"
}
check "the state publisher refuses to publish a credential" migration_publisher_refuses_credentials

migration_documents_itself() {
  [ -s "$REPO_ROOT/docs/MIGRATION-IRAN-FA.md" ]
}
check "the Persian migration runbook exists" migration_documents_itself

migration_tests_pass() {
  bash "$REPO_ROOT/scripts/migration/tests/test-migration.sh" >/dev/null 2>&1
}
check "the migration test suite passes" migration_tests_pass

# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
printf '\n----------------------------------------------------------------\n'
printf 'check_deploy: %d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED_NAMES[*]}"
  exit 1
fi
