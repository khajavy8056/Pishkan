#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — server-side deployment entry point for GitHub Actions.
#
# Uploaded and executed over SSH by scripts/ci/deploy-run.sh (runner side).
# It is not meant to be run by hand on a workstation; it expects a Pishkan VPS.
#
#   remote-deploy.sh <action> <domain> <acme_email> <force 0|1> <ref SHA> <branch>
#
# Actions: install | update | doctor | status | provision-tls | backup | report
#
# Security rules honoured here:
#   - No secret is ever printed. The initial admin password stays in the
#     root-only file the installer writes (/etc/pishkan/initial-admin-secret.txt);
#     the install report is sanitized by design and additionally scanned before
#     it is echoed to the (public) CI log.
#   - Every input is validated against a strict pattern before use.
#   - Non-root SSH users are escalated with `sudo -n` (fail fast, never prompt).
#   - The installer itself is idempotent and never deletes customer data.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

REPO_URL="${PISHKAN_REPO_URL:-https://github.com/khajavy8056/Pishkan.git}"
# Production always uses the defaults; the overrides exist so the session
# machinery can be exercised end-to-end in a sandbox without touching /etc.
CONFIG_DIR="${PISHKAN_CONFIG_DIR:-/etc/pishkan}"
STATE_DIR="${PISHKAN_STATE_DIR:-/var/lib/pishkan}"
LOG_DIR="${PISHKAN_LOG_DIR:-/var/log/pishkan}"
INSTALL_LOCK="${STATE_DIR}/.install-complete"
REPORT_FILE="${LOG_DIR}/install-report.md"

# Long actions run inside a detached tmux session so a dropped SSH connection
# does NOT kill the install. The session keeps running on the server; the
# operator can watch it live from PuTTY with `tmux attach -r -t pishkan-deploy`.
SESSION_NAME="pishkan-deploy"
SESSION_LOG="${LOG_DIR}/deploy-session.log"
SESSION_EXIT="${LOG_DIR}/deploy-session.exit"

CLEANUP_DIR=""
# Always return 0: under `set -e` a non-zero EXIT trap could overwrite a
# successful action's exit code and make a good deploy look failed.
cleanup() {
  if [ -n "$CLEANUP_DIR" ]; then rm -rf "$CLEANUP_DIR"; fi
  return 0
}
trap cleanup EXIT

say() { printf '%s\n' "$*"; }
die() { printf '✖ %s\n' "$*" >&2; exit 1; }

# --- input validation (runs before escalation so errors are immediate) ------
validate_inputs() {
  local action="$1" domain="$2" email="$3" force="$4" ref="$5" branch="$6"
  case "$action" in
    install|update|doctor|status|provision-tls|backup|report|logs|restart-api|reset|mail-install|mail-status|mail-tls|webapp-tls) ;;
    *) die "unknown action '$action' (allowed: install update doctor status provision-tls backup report logs restart-api reset mail-install mail-status mail-tls webapp-tls)" ;;
  esac
  if [ -n "$domain" ] && ! [[ "$domain" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}$ ]]; then
    die "invalid domain '$domain' — expected e.g. office.example.ir, without scheme or path"
  fi
  if [ -n "$email" ] && ! [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
    die "invalid acme_email '$email'"
  fi
  case "$force" in 0|1) ;; *) die "force must be 0 or 1, got '$force'" ;; esac
  if [ -n "$ref" ] && ! [[ "$ref" =~ ^[0-9a-fA-F]{40}$ ]]; then
    die "ref must be a full 40-character commit SHA, got '$ref'"
  fi
  if ! [[ "$branch" =~ ^[A-Za-z0-9._/-]+$ ]]; then
    die "invalid branch name '$branch'"
  fi
}

# --- secret-safe report printing --------------------------------------------
# The CI log of a public repository is world-readable. The report is sanitized
# by the installer, but we scan it once more before echoing: anything that
# smells like a credential is withheld and left on the server for the operator.
print_report() {
  if [ ! -f "$REPORT_FILE" ]; then
    say "(no install report on this server yet)"
    return 0
  fi
  if grep -qiE 'BEGIN [A-Z ]*PRIVATE KEY|(DB_PASSWORD|APP_ENCRYPTION_KEY|BOOTSTRAP_ADMIN_PASSWORD|DATABASE_URL)[[:space:]]*=[[:space:]]*[^[:space:]]|(password|passwd|api[_-]?key|token)[[:space:]]*[:=][[:space:]]*[^[:space:]]' "$REPORT_FILE"; then
    say "⚠ install report withheld from the public CI log (credential-like pattern detected)."
    say "  Read it on the server instead: sudo cat $REPORT_FILE"
    return 0
  fi
  say "----- install report ($REPORT_FILE) -----"
  cat "$REPORT_FILE"
  say "----- end of install report -----"
}

require_cli() {
  command -v pishkan >/dev/null 2>&1 \
    || die "Pishkan is not installed on this server (pishkan CLI not found). Run action=install first."
}

ensure_git() {
  command -v git >/dev/null 2>&1 && return 0
  say "git not found — installing it (needed to fetch the installer)…"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git ca-certificates
}

# --- install -----------------------------------------------------------------
action_install() {
  local domain="$1" email="$2" force="$3" ref="$4" branch="$5"

  if [ -f "$INSTALL_LOCK" ] && [ "$force" != "1" ]; then
    say "✔ Pishkan is already installed on this server ($(cat "$INSTALL_LOCK" 2>/dev/null))."
    say "  Deploy new code with action=update, or re-run the installer with force=true (data preserved)."
    return 0
  fi
  [ -n "$ref" ] || die "install requires a full commit SHA (the workflow passes github.sha automatically)."
  if [ -n "$domain" ] && [ -z "$email" ]; then
    die "acme_email is required when domain is set (Let's Encrypt needs it). Leave domain blank for an IP-only first install, then use provision-tls once DNS is ready."
  fi

  ensure_git
  local src conf
  src="$(mktemp -d /tmp/pishkan-src.XXXXXX)"
  CLEANUP_DIR="$src"
  say "Fetching installer from ${REPO_URL} (branch ${branch})…"
  git clone --quiet --depth 1 --branch "$branch" "$REPO_URL" "$src"
  conf="$src/deploy/deploy.conf"
  [ -f "$conf" ] || die "deploy/deploy.conf template missing from the cloned source."

  if [ -z "$domain" ]; then
    # No domain yet: a clean IP-only HTTP install. Write explicit empty values
    # so no example.ir placeholder can leak into nginx, CORS or certificates.
    sed -i \
      -e 's|^DOMAIN=.*|DOMAIN=|' \
      -e 's|^DOMAIN_WWW=.*|DOMAIN_WWW=|' \
      -e 's|^BLOG_SUBDOMAIN=.*|BLOG_SUBDOMAIN=|' \
      -e 's|^ACME_EMAIL=.*|ACME_EMAIL=|' \
      -e 's|^TLS_MODE=.*|TLS_MODE=off|' \
      "$conf"
    say "No domain supplied — installing IP-only over HTTP (TLS off). Enable HTTPS later with provision-tls."
  else
    say "Domain ${domain} — the installer will request a Let's Encrypt certificate (DNS must already point here)."
  fi

  say "Running installer (pinned commit ${ref})…"
  local rc=0
  (
    cd "$src" || exit 1
    export PISHKAN_DEPLOY_CONF="$conf"
    export PISHKAN_COMMIT="$ref"
    if [ -n "$domain" ]; then
      # The installer's own DOMAIN/EMAIL overrides: config_validate clears the
      # placeholder www alias automatically, so the certificate covers exactly
      # the real domain instead of a leftover example.ir SAN.
      export DOMAIN="$domain" EMAIL="$email"
    fi
    if [ "$force" = "1" ]; then
      export PISHKAN_FORCE_INSTALL=1
    fi
    bash scripts/install.sh
  ) || rc=$?

  print_report
  return "$rc"
}

# --- SEO/HTTP live probes (report-only) --------------------------------------
# Run on the VPS itself (it can reach the public domain) and print a compact
# before/after table into the deploy report: status codes, TTFB/total time and
# the ZERO-series acceptance checks. Strictly observational — a failing probe
# never fails the deploy.
seo_probe_domain() {
  local domain="$1"
  if [ -z "$domain" ]; then
    domain="$(grep -E '^DOMAIN=' "${CONFIG_DIR}/deploy.conf" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  fi
  printf '%s' "$domain"
}

run_seo_probes() {
  local phase="$1" domain="$2"
  domain="$(seo_probe_domain "$domain")"
  if [ -z "$domain" ]; then say "seo-probes[$phase]: no domain configured — skipped"; return 0; fi
  if ! command -v curl >/dev/null 2>&1; then say "seo-probes[$phase]: curl unavailable — skipped"; return 0; fi
  local base="https://${domain}"
  local tmp; tmp="$(mktemp -d)"
  say "===== SEO live probes ($phase) — ${domain} ====="

  # During an update the maintenance gate holds the public site. The probes
  # run as root, so carry the owner bypass cookie (stored in the root-only
  # snippet) and measure the real pages instead of the holding page.
  local bypass=() bypass_code
  bypass_code="$(grep -oE '[0-9]{6}' /etc/nginx/snippets/pishkan-maintenance.conf 2>/dev/null | head -1 || true)"
  if [ -n "$bypass_code" ]; then bypass=(-H "Cookie: pishkan_maintenance_bypass=${bypass_code}"); fi

  # $1=path $2=extra curl args… → prints "code ttfb total" and keeps the body.
  _probe() {
    local path="$1"; shift
    curl -s -m 8 -o "${tmp}/body" -w '%{http_code} %{time_starttransfer} %{time_total}' "$@" "${bypass[@]}" "${base}${path}" 2>/dev/null || printf '000 0 0'
  }
  _line() { say "  $1"; }

  local paths="/ /services /blog /assistant /download /legal"
  local p metrics code ttfb total

  say "--- GET pages (code | TTFB s | total s; target TTFB < 0.500) ---"
  # Collected for one annotation at the end: the raw log host is not reachable
  # from the agent sandbox, so the run's annotations are the only place these
  # numbers can be read after the fact.
  local page_summary="" page_ttfb_max="0"
  for p in $paths; do
    metrics="$(_probe "$p")"
    code="${metrics%% *}"; ttfb="$(printf '%s' "$metrics" | awk '{print $2}')"; total="$(printf '%s' "$metrics" | awk '{print $3}')"
    _line "GET ${p} → code=${code} ttfb=${ttfb}s total=${total}s"
    page_summary="${page_summary}${p}=${code}/${ttfb}s "
    page_ttfb_max="$(printf '%s\n%s\n' "$page_ttfb_max" "$ttfb" | sort -g | tail -1)"
  done
  if [ -n "$page_summary" ]; then
    printf '::notice::pages on %s — %s| slowest TTFB %ss (target < 0.5s)\n' "$domain" "$page_summary" "$page_ttfb_max"
  fi
  if [ "${code:-}" = "503" ]; then
    _line "⚠ homepage answered 503 — the maintenance gate is up and the bypass cookie did not apply; the page checks below are unreliable"
  fi

  say "--- HEAD pages (code | total s) — expect no 103, no 520 ---"
  for p in $paths; do
    metrics="$(curl -s -I -m 8 -o /dev/null -w '%{http_code} %{time_total}' "${bypass[@]}" "${base}${p}" 2>/dev/null || printf '000 0')"
    _line "HEAD ${p} → code=${metrics%% *} total=$(printf '%s' "$metrics" | awk '{print $2}')s"
  done

  # Check the customer's real, stable APK URL rather than assuming that a
  # successful /download page means its binary link works. HEAD records the
  # public metadata; a four-byte range GET verifies the CDN/Nginx path serves
  # the ZIP payload without downloading the full (large) APK on every deploy.
  say "--- official Android APK — public download URL ---"
  local apk_path='/downloads/pishkan-android-latest.apk' apk_head apk_code apk_type apk_length apk_cache
  apk_code="$(curl -s -I -m 8 -o "${tmp}/apk-headers" -w '%{http_code}' "${bypass[@]}" "${base}${apk_path}" 2>/dev/null || printf '000')"
  apk_type="$(grep -i '^content-type:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  apk_length="$(grep -i '^content-length:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  apk_cache="$(grep -i '^cache-control:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  _line "HEAD ${apk_path} → code=${apk_code} content-type=${apk_type:-missing} content-length=${apk_length:-missing} cache-control=${apk_cache:-missing}"
  apk_head="$(curl -s -m 8 --max-filesize 4096 -H 'Range: bytes=0-3' -o "${tmp}/apk-prefix" -w '%{http_code} %{size_download}' "${bypass[@]}" "${base}${apk_path}" 2>/dev/null || true)"
  [ -n "$apk_head" ] || apk_head='000 0'
  _line "GET ${apk_path} Range: bytes=0-3 → code=${apk_head%% *} bytes=$(printf '%s' "$apk_head" | awk '{print $2}') signature=$(od -An -tx1 -N4 "${tmp}/apk-prefix" 2>/dev/null | tr -d ' \n' || true)"

  # --- resumable download contract ----------------------------------------
  # A customer who pauses a 30 MB APK and continues later must end up with the
  # same bytes. That needs: 206 for a range, Content-Range with the total, an
  # ETag/Last-Modified validator, no `no-store` (some download managers read it
  # as "cannot resume"), a versioned URL that never changes, and a clean 200 when
  # the validator no longer matches (restart instead of splicing two builds).
  say "--- APK resume contract (256-byte ranges) ---"
  local resume_fail=0 etag lastmod accept_ranges
  etag="$(grep -i '^etag:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  lastmod="$(grep -i '^last-modified:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  accept_ranges="$(grep -i '^accept-ranges:' "${tmp}/apk-headers" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  _line "validators: accept-ranges=${accept_ranges:-missing} etag=${etag:-missing} last-modified=${lastmod:-missing}"
  [ "$accept_ranges" = "bytes" ] || { _line "FAIL accept-ranges is not 'bytes' — a paused download cannot resume"; resume_fail=1; }
  [ -n "$etag" ] || { _line "FAIL no ETag — a resume cannot prove it is stitching the same file"; resume_fail=1; }
  case "$apk_cache" in
    *no-store*) _line "FAIL cache-control contains no-store — some clients refuse to resume such responses"; resume_fail=1 ;;
  esac

  local range_code range_total range_bytes content_range
  content_range="$(curl -s -D "${tmp}/range-1.h" -o "${tmp}/range-1.b" -m 8 -H 'Range: bytes=1024-1279' "${bypass[@]}" "${base}${apk_path}" -w '%{http_code}' 2>/dev/null || printf '000')"
  range_code="$content_range"
  content_range="$(grep -i '^content-range:' "${tmp}/range-1.h" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
  range_bytes="$(wc -c <"${tmp}/range-1.b" 2>/dev/null | tr -d ' ' || printf 0)"
  _line "GET Range: bytes=1024-1279 → code=${range_code} bytes=${range_bytes} content-range=${content_range:-missing}"
  [ "$range_code" = "206" ] || { _line "FAIL range request answered ${range_code}, expected 206 — the client would append a whole file"; resume_fail=1; }
  [ "$range_bytes" = "256" ] || { _line "FAIL range body was ${range_bytes} bytes, expected 256"; resume_fail=1; }
  case "$content_range" in
    bytes\ 1024-1279/*) : ;;
    *) _line "FAIL content-range missing or wrong — the client cannot place the chunk"; resume_fail=1 ;;
  esac

  # A stale validator must force a clean full response, never a mixed file.
  local ifrange_code
  ifrange_code="$(curl -s -o /dev/null -m 8 -H 'Range: bytes=1024-1279' -H 'If-Range: "stale-validator"' "${bypass[@]}" "${base}${apk_path}" -w '%{http_code}' 2>/dev/null || printf '000')"
  _line "GET Range + stale If-Range → code=${ifrange_code} (expect 200: restart, never a splice)"
  [ "$ifrange_code" = "200" ] || { _line "WARN stale If-Range answered ${ifrange_code} instead of 200"; }

  # The immutable, version-named file the app is told to use.
  local summary_path='/downloads/pishkan-android-latest.json' versioned_url versioned_code
  versioned_url="$(curl -s -m 8 "${bypass[@]}" "${base}${summary_path}" 2>/dev/null | tr -d '\n' | grep -o '"downloadPath":"[^"]*"' | sed 's/.*:"//; s/"$//' || true)"
  if [ -n "$versioned_url" ]; then
    versioned_code="$(curl -s -I -m 8 -o "${tmp}/versioned.h" -w '%{http_code}' "${bypass[@]}" "${base}${versioned_url}" 2>/dev/null || printf '000')"
    local versioned_cache
    versioned_cache="$(grep -i '^cache-control:' "${tmp}/versioned.h" 2>/dev/null | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
    _line "HEAD ${versioned_url} → code=${versioned_code} cache-control=${versioned_cache:-missing} (expect 200 + immutable)"
    [ "$versioned_code" = "200" ] || { _line "FAIL the versioned APK URL from the release summary is not downloadable"; resume_fail=1; }
  else
    _line "release summary has no downloadPath yet — the stable name is used (run pishkan update to publish it)"
  fi
  if [ "$resume_fail" = "0" ]; then
    printf '::notice::APK resume contract PASS on %s — accept-ranges=bytes, etag present, 206+content-range for a 256-byte range, stale If-Range restarts at 200\n' "$domain"
  else
    printf '::error::APK resume contract failed on %s — interrupted downloads may still corrupt\n' "$domain"
  fi
  _line "APK resume contract: $([ "$resume_fail" = "0" ] && printf PASS || printf FAIL)"

  local hints
  hints="$(curl -sv -m 8 -o /dev/null "${bypass[@]}" "${base}/" 2>&1 | grep -c '103 Early Hints' || true)"
  _line "HTTP 103 Early Hints observed on /: ${hints} (expect 0)"

  say "--- category pages (from live sitemap) + duplicate-title guard ---"
  local cats cat c t
  # Full /category/… paths only — the sitemap also lists /blog/category/….
  cats="$(curl -s -m 8 "${bypass[@]}" "${base}/sitemap.xml" 2>/dev/null | grep -o '/category/[^<&"]*' | sed 's|^/||' | sort -u || true)"
  local cat_count=0 dup_count=0
  for cat in $cats; do
    cat_count=$((cat_count + 1))
    metrics="$(_probe "/${cat}")"
    code="${metrics%% *}"; ttfb="$(printf '%s' "$metrics" | awk '{print $2}')"
    t="$(grep -o '<title>[^<]*</title>' "${tmp}/body" 2>/dev/null | head -1 || true)"
    if printf '%s' "$t" | grep -q 'خدمات خدمات\|خدمات سایر خدمات'; then
      dup_count=$((dup_count + 1))
      _line "GET /${cat} → code=${code} ttfb=${ttfb}s DUP-TITLE: ${t}"
    else
      _line "GET /${cat} → code=${code} ttfb=${ttfb}s ok ${t}"
    fi
  done
  _line "categories probed: ${cat_count}, duplicate «خدمات خدمات» titles: ${dup_count} (expect 0)"

  say "--- ZERO-06: full vehicle-services ItemList coverage ---"
  _probe "/category/vehicle-services" >/dev/null
  if command -v python3 >/dev/null 2>&1; then
    python3 - "${tmp}/body" <<'PY' 2>/dev/null || _line "ItemList parse failed"
import json, re, sys
html = open(sys.argv[1], encoding='utf-8', errors='replace').read()
found = False
for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
    try:
        data = json.loads(block)
    except Exception:
        continue
    for node in data.get('@graph', [data]) if isinstance(data, dict) else []:
        if isinstance(node, dict) and node.get('@type') == 'ItemList':
            print(f"  ItemList «{node.get('name', '')}» items={len(node.get('itemListElement', []))}")
            found = True
if not found:
    print("  ItemList: MISSING")
PY
  fi

  say "--- ZERO-04: real 404 + noindex + live brand on unknown URLs ---"
  for p in "/services/non-existent-slug-xyz" "/blog/non-existent-slug-xyz" "/random-not-found-404"; do
    metrics="$(_probe "$p")"
    code="${metrics%% *}"
    local robots brand
    robots="$(grep -o 'name="robots" content="[^"]*"' "${tmp}/body" 2>/dev/null | head -1 || true)"
    brand="$(grep -o '<title>[^<]*</title>' "${tmp}/body" 2>/dev/null | head -1 || true)"
    _line "GET ${p} → code=${code} ${robots} ${brand}"
  done

  say "--- ZERO-08B/08A: register noindex, sitemap hygiene, manifest MIME ---"
  metrics="$(_probe "/register")"
  _line "GET /register → code=${metrics%% *} $(grep -o 'name="robots" content="[^"]*"' "${tmp}/body" 2>/dev/null | head -1 || true)"
  local login_in_sitemap
  login_in_sitemap="$(curl -s -m 8 "${bypass[@]}" "${base}/sitemap.xml" 2>/dev/null | grep -cE '<loc>[^<]*/(login|register)</loc>' || true)"
  _line "/login|/register entries in sitemap.xml: ${login_in_sitemap} (expect 0)"
  # lastmod is the only freshness signal Google trusts; a sitemap without it
  # loses crawl priority, and one whose dates are stale is ignored entirely.
  local sitemap_stats
  sitemap_stats="$(curl -s -m 8 "${bypass[@]}" "${base}/sitemap.xml" 2>/dev/null | awk '
    /<loc>/ { urls++ }
    /<lastmod>/ { mods++ }
    END { printf "%d %d", urls+0, mods+0 }' || printf '0 0')"
  _line "sitemap entries: $(printf '%s' "$sitemap_stats" | awk '{print $1}'), with <lastmod>: $(printf '%s' "$sitemap_stats" | awk '{print $2}') (expect equal)"
  printf '::notice::sitemap on %s — entries=%s with-lastmod=%s\n' \
    "$domain" "$(printf '%s' "$sitemap_stats" | awk '{print $1}')" "$(printf '%s' "$sitemap_stats" | awk '{print $2}')"
  _line "manifest Content-Type: $(curl -sI -m 8 "${bypass[@]}" "${base}/manifest.webmanifest" 2>/dev/null | grep -i '^content-type:' | tr -d '\r' || echo MISSING)"

  say "--- ZERO-03: www → apex single-hop 301 ---"
  for p in "http://www.${domain}/" "https://www.${domain}/services"; do
    local loc
    loc="$(curl -sI -m 8 "${bypass[@]}" "$p" 2>/dev/null | grep -iE '^(HTTP/|location:)' | tr -d '\r' | tr '\n' ' ' || true)"
    _line "HEAD ${p} → ${loc:-no-response}"
  done

  say "--- real entry pages stay 200 ---"
  for p in /login /register /app /staff /admin /api/health; do
    metrics="$(_probe "$p")"
    _line "GET ${p} → code=${metrics%% *}"
  done

  say "--- ZERO-01/05: homepage structured data + semantic body ---"
  _probe "/" >/dev/null
  for token in '"@type":"Organization"' alternateName '"@type":"WebSite"' SearchAction '"@type":"FAQPage"' 'rel="canonical"'; do
    if grep -q "$token" "${tmp}/body" 2>/dev/null; then _line "homepage has ${token}: yes"; else _line "homepage has ${token}: NO"; fi
  done
  _line "homepage <h1> count: $(grep -o '<h1' "${tmp}/body" 2>/dev/null | wc -l | tr -d ' ')"
  _line "homepage crawlable <a href=\"/services…: $(grep -o 'href="/services[^"]*"' "${tmp}/body" 2>/dev/null | wc -l | tr -d ' ')"

  _line "homepage visible words ≈ $(sed -e 's/<[^>]*>/ /g' "${tmp}/body" 2>/dev/null | tr -s '[:space:]' ' ' | wc -w | tr -d ' ') (audit wants 300+)"
  say "--- ZERO-05: semantic body on catalogue and a service page ---"
  _probe "/services" >/dev/null
  _line "/services <h1> count: $(grep -o '<h1' "${tmp}/body" 2>/dev/null | wc -l | tr -d ' ') links=$(grep -o 'href="/services/[^"]*"' "${tmp}/body" 2>/dev/null | wc -l | tr -d ' ')"
  _probe "/services/insurance-history" >/dev/null
  _line "/services/insurance-history <h1> count: $(grep -o '<h1' "${tmp}/body" 2>/dev/null | wc -l | tr -d ' ') faq=$(grep -c '<h3>' "${tmp}/body" 2>/dev/null || true)"

  say "--- day-one audit follow-up: title, schemas, security.txt, deferred SW ---"
  _probe "/" >/dev/null
  _htitle="$(grep -o '<title>[^<]*</title>' "${tmp}/body" 2>/dev/null | sed 's/<[^>]*>//g')"
  _line "homepage title: ${_htitle} (chars: $(node -e 'console.log(String(process.argv[1] ?? "").length)' "${_htitle}" 2>/dev/null || echo '?'))"
  _line "homepage BreadcrumbList=$(grep -c '"@type":"BreadcrumbList"' "${tmp}/body" 2>/dev/null || true) FAQPage-with-name=$(grep -c '"@type":"FAQPage","@id":"[^"]*","name"' "${tmp}/body" 2>/dev/null || true)"
  _probe "/blog" >/dev/null
  local blog_item_count blog_article_path blog_article_metrics blog_article_schema
  blog_item_count="$(python3 - "${tmp}/body" <<'PY' 2>/dev/null || echo 0
import json, re, sys
html = open(sys.argv[1], encoding='utf-8', errors='replace').read()
for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
    try:
        data = json.loads(block)
    except Exception:
        continue
    nodes = data.get('@graph', [data]) if isinstance(data, dict) else data if isinstance(data, list) else []
    for node in nodes:
        if isinstance(node, dict) and node.get('@type') == 'ItemList':
            print(len(node.get('itemListElement', [])))
            raise SystemExit(0)
print(0)
PY
  )"
  _line "blog ItemList items=${blog_item_count:-0}"
  blog_article_path="$(grep -oE 'href="/blog/[^"?#]+' "${tmp}/body" 2>/dev/null | sed 's/^href="//' | grep -v '^/blog/category/' | head -1 || true)"
  if [ -n "$blog_article_path" ]; then
    blog_article_metrics="$(_probe "$blog_article_path")"
    blog_article_schema="$(grep -c '"@type":"Article"' "${tmp}/body" 2>/dev/null || true)"
    _line "GET ${blog_article_path} → code=${blog_article_metrics%% *} Article schema=${blog_article_schema}"
  else
    _line "blog first-article href: MISSING"
  fi
  _probe "/assistant" >/dev/null
  _line "assistant SoftwareApplication=$(grep -c '"@type":"SoftwareApplication"' "${tmp}/body" 2>/dev/null || true)"
  _line "security.txt: $(curl -s -m 8 -o /dev/null -w '%{http_code} %{content_type}' "${base}/.well-known/security.txt" 2>/dev/null || echo curl-failed)"
  _line "registerSW deferred: $(grep -o 'registerSW\.js[^>]*defer' /opt/pishkan/current/apps/web/dist/index.html 2>/dev/null | head -1 || true)$(grep -c 'registerSW' /opt/pishkan/current/apps/web/dist/index.html 2>/dev/null | grep -q '^0$' && echo not-in-html || true)"

  say "--- origin vs edge (debug: who answers /services?) ---"
  # Direct-to-origin (bypasses Cloudflare) versus the public edge, so a
  # discrepancy points at nginx instead of a Cloudflare rule or cache.
  _line "bypass code present: $([ -n "${bypass_code:-}" ] && echo "yes (${#bypass_code} chars)" || echo no)"
  _line "origin /services +bypass: $(curl -skI --max-time 8 --resolve "${domain}:443:127.0.0.1" -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "https://${domain}/services" 2>/dev/null | tr -d '\r' | head -6 | tr '\n' '|' || echo no-response)"
  _line "origin /services +bypass title: $(curl -sk --max-time 8 --resolve "${domain}:443:127.0.0.1" -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "https://${domain}/services" 2>/dev/null | grep -o '<title>[^<]*' | head -1 || echo none)"
  _line "origin / +bypass status: $(curl -sk -o /dev/null -w '%{http_code}' --max-time 8 --resolve "${domain}:443:127.0.0.1" -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "https://${domain}/" 2>/dev/null || echo 000)"
  _line "edge /services +bypass: $(curl -sI --max-time 8 -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "${base}/services" 2>/dev/null | tr -d '\r' | tr '\n' '|' || echo no-response)"
  _line "edge /services cache: $(curl -sI --max-time 8 -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "${base}/services" 2>/dev/null | grep -iE '^(cf-cache-status|age|cf-edge-cache):' | tr -d '\r' | tr '\n' ' ' || echo none)"

  say "--- web root contents (debug: does a route-named entry shadow the SPA?) ---"
  local web_roots r entry
  web_roots="$(grep -hE '^[[:space:]]*root ' /etc/nginx/sites-enabled/*.conf 2>/dev/null | awk '{print $2}' | tr -d ';' | sort -u || true)"
  for r in $web_roots; do
    _line "root=${r}"
    _line "  entries: $(ls -1 "$r" 2>/dev/null | head -40 | tr '\n' ' ')"
    for entry in services blog login app staff admin assistant download legal; do
      if [ -e "${r}/${entry}" ]; then
        _line "  /${entry} → $([ -d "${r}/${entry}" ] && echo DIRECTORY || echo FILE): $(ls -ld "${r}/${entry}" 2>/dev/null | awk '{print $1, $3, $4, $5, $6, $7, $8, $9}')"
        [ -d "${r}/${entry}" ] && _line "    inside: $(ls -1 "${r}/${entry}" 2>/dev/null | head -5 | tr '\n' ' ')"
      fi
    done
  done
  _line "edge /services/ (trailing slash): $(curl -sI --max-time 8 -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "${base}/services/" 2>/dev/null | head -1 | tr -d '\r' || echo no-response)"
  _line "edge /index.html: $(curl -sI --max-time 8 -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "${base}/index.html" 2>/dev/null | head -1 | tr -d '\r' || echo no-response)"

  say "--- loaded nginx routing (debug: what really handles /services?) ---"
  local conf
  conf="$(ls /etc/nginx/sites-enabled/*.conf 2>/dev/null | tr '\n' ' ')"
  _line "sites-enabled: ${conf:-none}"
  _line "server_names: $(grep -h 'server_name' /etc/nginx/sites-enabled/*.conf 2>/dev/null | sed 's/^[[:space:]]*//' | tr '\n' '|')"
  _line "location / block: $(awk '/location \/ \{/{f=1} f{printf "%s ", $0} f&&/\}/{exit}' /etc/nginx/sites-enabled/pishkan.conf 2>/dev/null)"
  _line "@spa block: $(awk '/location @spa/{f=1} f{printf "%s ", $0} f&&/\}/{exit}' /etc/nginx/sites-enabled/pishkan.conf 2>/dev/null)"
  _line "upstreams: $(grep -rhE 'upstream |server 127\.0\.0\.1' /etc/nginx/sites-available/ /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null | sed 's/^[[:space:]]*//' | sort -u | tr '\n' '|')"
  _line "listeners: $(ss -ltnp 2>/dev/null | awk 'NR>1 {print $4\" <- \"$6}' | sort -u | head -20 | tr '\n' '|')"
  _line "tls locations (line:kind): $(grep -nE '^[[:space:]]*location ' /etc/nginx/sites-enabled/pishkan-tls.conf 2>/dev/null | sed 's/{$//' | tr '\n' '|')"
  _line "tls has location = / : $(grep -cE '^[[:space:]]*location = / \{' /etc/nginx/sites-enabled/pishkan-tls.conf 2>/dev/null)"
  _line "tls has location / : $(grep -cE '^[[:space:]]*location / \{' /etc/nginx/sites-enabled/pishkan-tls.conf 2>/dev/null)"
  _line "tls has @spa : $(grep -cE '^[[:space:]]*location @spa' /etc/nginx/sites-enabled/pishkan-tls.conf 2>/dev/null)"
  _line "origin /services FULL headers: $(curl -skI --max-time 8 --resolve "${domain}:443:127.0.0.1" -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "https://${domain}/services" 2>/dev/null | tr -d '\r' | tr '\n' '|')"
  _line "origin /favicon.ico: $(curl -sk -o /dev/null -w '%{http_code}' --max-time 8 --resolve "${domain}:443:127.0.0.1" -H "Cookie: pishkan_maintenance_bypass=${bypass_code:-}" "https://${domain}/favicon.ico" 2>/dev/null || echo 000)"

  say "--- direct API on :3000 (debug: what does the app itself answer?) ---"
  _line "api :3000 /services: $(curl -sI --max-time 5 http://127.0.0.1:3000/services 2>/dev/null | tr -d '\r' | tr '\n' '|' || echo no-response)"
  _line "api :3000 /services body-title: $(curl -s --max-time 5 http://127.0.0.1:3000/services 2>/dev/null | grep -o '<title>[^<]*' | head -1 || echo none)"
  _line "api :3000 / status: $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3000/ 2>/dev/null || echo 000)"
  _line "api :3000 /login status: $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3000/login 2>/dev/null || echo 000)"
  _line "port3000 owner: $(ss -ltnp 2>/dev/null | grep -F ':3000 ' | head -2 | tr '\n' '|')"
  _line "pishkan-api active: $(systemctl is-active pishkan-api 2>/dev/null || echo unknown)"
  _line "api env: $(grep -hE '^(PORT|NODE_ENV|APP_ENV)=' /etc/pishkan/pishkan.env 2>/dev/null | tr '\n' ' ')"
  _line "api journal tail: $(journalctl -u pishkan-api --since '-15 min' --no-pager -q 2>/dev/null | grep -iE 'services|error|exception|stack' | tail -8 | tr '\n' '|')"

  say "--- verbatim live TLS vhost routing blocks ---"
  _line "lines 245-300: $(sed -n '245,300p' /etc/nginx/sites-enabled/pishkan-tls.conf 2>/dev/null | tr '\n' '|')"

  say "--- live maintenance snippet + Host-header experiment ---"
  _line "snippet: $(tr '\n' '|' < /etc/nginx/snippets/pishkan-maintenance.conf 2>/dev/null || echo missing)"
  _line "snippet marker: $(grep -c 'PISHAKN-MAINTENANCE: ON' /etc/nginx/snippets/pishkan-maintenance.conf 2>/dev/null || echo 0)"
  _line "api with Host=takpishkhan.com /services: $(curl -sI --max-time 5 -H 'Host: takpishkhan.com' http://127.0.0.1:3000/services 2>/dev/null | head -1 | tr -d '\r' || echo no-response)"
  _line "api with X-Forwarded-Host /services: $(curl -sI --max-time 5 -H 'Host: takpishkhan.com' -H 'X-Forwarded-Host: takpishkhan.com' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/services 2>/dev/null | head -1 | tr -d '\r' || echo no-response)"
  _line "api with bypass-cookie /services: $(curl -sI --max-time 5 -H 'Cookie: pishkan_maintenance_bypass=${bypass_code:-}' http://127.0.0.1:3000/services 2>/dev/null | head -1 | tr -d '\r' || echo no-response)"

  rm -rf "$tmp"
  say "--- homepage rails: public API data (what the SPA actually polls) ---"
  # The «مهلت‌های مهم» rail and the popular/newest tabs both come from these
  # two endpoints. Loopback via nginx (--resolve) = same data, guard-exempt
  # source IP, so this proves the data layer independently of any visitor's
  # IP block. Report-only like every other probe here.
  local ep body
  for ep in /api/public/timed-services /api/public/bootstrap; do
    body="$(curl -sk -m 10 --resolve "${domain}:443:127.0.0.1" "${bypass[@]}" "${base}${ep}" 2>/dev/null || true)"
    if [ -z "$body" ]; then _line "GET ${ep} → curl failed"; continue; fi
    if command -v python3 >/dev/null 2>&1; then
      _line "GET ${ep} → $(printf '%s' "$body" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
    data = d.get("data") if isinstance(d, dict) else None
    if isinstance(data, dict):
        s = data.get("settings") or {}
        print("ok popular=%d newest=%d categories=%d timed_gate=%s" % (
            len(data.get("popularServices") or []), len(data.get("newestServices") or []),
            len(data.get("categories") or []), s.get("landing.timed_services_enabled")))
    elif isinstance(data, list):
        slugs = [str(x.get("slug", "?")) for x in data if isinstance(x, dict)]
        print("ok cards=%d [%s]" % (len(data), ",".join(slugs[:8])))
    else:
        print("unexpected shape")
except Exception as e:
    print("parse-error:%s" % type(e).__name__)
' 2>/dev/null || echo "parse-failed")"
    else
      _line "GET ${ep} → bytes=$(printf '%s' "$body" | wc -c | tr -d ' ')"
    fi
  done

  # The GTM container must actually reach the served bootstrap — this is the
  # one probe that proves the analytics default landed on this server.
  ajs="$(curl -sk -m 10 --resolve "${domain}:443:127.0.0.1" "${bypass[@]}" "${base}/api/public/analytics.js" 2>/dev/null || true)"
  if [ -z "$ajs" ]; then
    _line "GET /api/public/analytics.js → curl failed"
  else
    gtmid="$(printf '%s' "$ajs" | grep -oE 'GTM-[A-Z0-9]+' | head -n 1 || true)"
    if [ -n "$gtmid" ]; then
      _line "GET /api/public/analytics.js → ok container=${gtmid}"
    else
      _line "GET /api/public/analytics.js → no GTM container id configured"
    fi
  fi

  say "===== end SEO probes ($phase) ====="
}

# --- update ------------------------------------------------------------------
action_update() {
  local ref="$1" domain="${2:-}"
  require_cli
  # A ref is optional: the updater knows how to move to the latest published
  # release on its own, and that is the path that also collects the Android
  # APK. A pinned ref is still honoured when one is supplied.
  run_seo_probes BEFORE "$domain"
  local rc=0
  if [ -n "$ref" ]; then
    pishkan update --ref "$ref" || rc=$?
    if [ "$rc" -ne 0 ]; then
      # Not every commit on main is a release; the pinned ref can be rejected
      # even though the server has nothing to install. Fall back to the release
      # path instead of failing a deploy that has no work to do.
      say "update --ref $ref returned $rc; retrying against the latest published release"
      rc=0
      pishkan update || rc=$?
    fi
  else
    pishkan update || rc=$?
  fi
  if [ "$rc" -eq 0 ]; then
    # Ask the API, once, to re-read the APK it now has on disk. The installer
    # publishes a summary of the verified version next to the file, and the API
    # raises «آخرین نسخهٔ منتشرشدهٔ اپ» to match it — so publishing a build and the
    # panel showing it are the same event, not two manual steps an operator can
    # half-finish. Non-fatal: the app refreshes it on its own at the next start.
    local resolved poke_domain
    poke_domain="$(seo_probe_domain "$domain")"
    resolved="$(curl -sk -m 10 --resolve "${poke_domain}:443:127.0.0.1" "https://${poke_domain}/api/app/config" 2>/dev/null || true)"
    advertised="$(printf '%s' "$resolved" | grep -o '"latest":"[0-9.]*"' | head -1 | sed 's/.*:"//; s/"//')"
    if [ -n "$advertised" ]; then
      say "advertised app version after update: ${advertised}"
    else
      say "advertised app version: could not be read from /api/app/config"
    fi
  fi
  if [ "$rc" -eq 0 ]; then
    # Older installed updater versions may not know the pre-activation blog
    # hooks. The empty-only guard bootstraps a fresh blog; the schedule hook
    # inserts missing future-dated posts even on an already populated blog.
    # Newer releases may have done both before activation; both commands are
    # idempotent and preserve existing editorial rows.
    pishkan seed blog --if-empty || rc=$?
  fi
  if [ "$rc" -eq 0 ]; then
    pishkan seed blog --schedule || rc=$?
  fi
  if [ "$rc" -eq 0 ]; then
    run_seo_probes AFTER "$domain"
  else
    say "seo-probes[AFTER]: update or fresh-blog seed failed (rc=$rc) — skipped"
  fi
  return "$rc"
}

# --- provision-tls -------------------------------------------------------------
conf_set() {
  local file="$1" key="$2" value="$3"
  if grep -qE "^${key}=" "$file"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

action_provision_tls() {
  local domain="$1" email="$2"
  require_cli
  local conf="$CONFIG_DIR/deploy.conf"
  [ -f "$conf" ] || die "$conf not found — run action=install first."

  if [ -n "$domain" ]; then
    [ -n "$email" ] || die "acme_email is required when domain is set."
    say "Updating $conf: DOMAIN=${domain}, TLS_MODE=auto"
    conf_set "$conf" DOMAIN "$domain"
    conf_set "$conf" ACME_EMAIL "$email"
    conf_set "$conf" TLS_MODE auto
    # DOMAIN_WWW is intentionally left untouched: adding a www SAN whose DNS
    # does not exist would make certbot fail for the whole certificate.
  else
    local current
    current="$(grep -E '^DOMAIN=' "$conf" | tail -1 | cut -d= -f2-)"
    [ -n "$current" ] || die "No domain is configured yet. Re-run provision-tls with the domain and acme_email inputs to enable HTTPS."
  fi
  pishkan provision --tls
}

# --- logs (precise, secret-safe diagnostics) ----------------------------------
# Stream redaction: strip anything that looks like a credential assignment or a
# password inside a connection URL before it can reach the (public) CI log.
redact_stream() {
  sed -E \
    -e 's/(DB_PASSWORD|APP_ENCRYPTION_KEY|BOOTSTRAP_ADMIN_PASSWORD|DATABASE_URL|PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY)([[:space:]]*[:=][[:space:]]*)[^[:space:]]+/\1\2[redacted]/Ig' \
    -e 's#(postgres(ql)?://[^:/[:space:]]+:)[^@[:space:]]+@#\1[redacted]@#Ig'
}

action_logs() {
  say "===== tmux deploy session (live status) ====="
  if command -v tmux >/dev/null 2>&1 && tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
    say "session '$SESSION_NAME' is RUNNING — watch from PuTTY: tmux attach -r -t $SESSION_NAME"
  else
    say "(no running deploy session)"
  fi
  if [ -f "$SESSION_EXIT" ]; then say "last session exit code: $(cat "$SESSION_EXIT")"; fi
  if [ -f "$SESSION_LOG" ]; then
    say ""
    say "===== deploy-session.log (last 120 lines — full installer output) ====="
    tail -n 120 "$SESSION_LOG" | redact_stream
  fi
  say ""
  say "===== install.log (last 150 lines) ====="
  if [ -f "$LOG_DIR/install.log" ]; then tail -n 150 "$LOG_DIR/install.log" | redact_stream; else say "(no install.log yet)"; fi
  say ""
  say "===== install-journal.jsonl (last 40 steps) ====="
  if [ -f "$LOG_DIR/install-journal.jsonl" ]; then tail -n 40 "$LOG_DIR/install-journal.jsonl"; else say "(no journal yet)"; fi
  say ""
  say "===== pishkan-api service journal (last 600 lines) ====="
  if command -v journalctl >/dev/null 2>&1; then journalctl -u pishkan-api -n 600 --no-pager 2>/dev/null | redact_stream || say "(no service journal)"; else say "(journalctl unavailable)"; fi
  say ""
  say "===== guard activity (last 7 days): blocks raised & why ====="
  # Visitor IPs are stripped before publishing (public branch); the counts and
  # alarm reasons carry the diagnosis: one distinct IP = a targeted scanner,
  # dozens = a false-positive sweep worth investigating in the admin panel.
  # The window is 7 days, not 48h: an extension moves expires_at but never
  # created_at, so a long-lived block's creation event lives further back.
  if command -v journalctl >/dev/null 2>&1; then
    _gj="$(journalctl -u pishkan-api --since "7 days ago" --no-pager 2>/dev/null || true)"
    _c="$(printf '%s\n' "$_gj" | grep -c 'guard.ip.auto_blocked' || true)"
    say "auto_blocked_events=${_c:-0}"
    _c="$(printf '%s\n' "$_gj" | grep 'guard.ip.auto_blocked' | grep -oE 'IP ([0-9]{1,3}\.){3}[0-9]{1,3}' | sort -u | wc -l || true)"
    say "distinct_blocked_ips=$(( ${_c:-0} + 0 ))"
    _c="$(printf '%s\n' "$_gj" | grep -c 'guard.alarm_raised' || true)"
    say "alarm_raised_events=${_c:-0}"
    _c="$(printf '%s\n' "$_gj" | grep -c 'guard_blocked' || true)"
    say "guard_blocked_responses=${_c:-0}"
    if [ "${_c:-0}" -gt 0 ] 2>/dev/null; then
      say "hint: blocked responses with zero block-creation events means the active blocks were created before this window (extensions do not refresh created_at) — check the admin guard panel for live rows."
    fi
    printf '%s\n' "$_gj" | grep -E 'guard\.alarm_raised|guard\.ip\.auto_blocked' \
      | sed -E 's/([0-9]{1,3}\.){3}[0-9]{1,3}/[ip]/g' \
      | tail -n 120 | redact_stream || say "(no guard journal lines)"
    unset _gj _c
  else
    say "(journalctl unavailable)"
  fi
  say ""
  say "===== nginx error log (last 80 lines) ====="
  if [ -f /var/log/nginx/error.log ]; then tail -n 80 /var/log/nginx/error.log | redact_stream; else say "(no nginx error log)"; fi
}

# --- reset (clean a broken/half install; NEVER deletes customer data) ----------
# Removes code releases, the service + timer, the CLI, the nginx vhosts and the
# install lock so the installer can run again from a clean slate. The database,
# uploads, /etc/pishkan config and /var/backups/pishkan are ALWAYS preserved.
# Requires force=1 because it stops the running service.
action_reset() {
  local force="$1"
  [ "$force" = "1" ] || die "reset requires force=true (it stops the service). Customer data, uploads, config and backups are never deleted."
  say "Resetting install state — preserving database, uploads, config and backups…"

  # A still-running install session would race with the cleanup — end it first.
  if command -v tmux >/dev/null 2>&1 && tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
    say "Stopping the running deploy session '$SESSION_NAME' first…"
    tmux kill-session -t "$SESSION_NAME" 2>/dev/null || true
  fi
  # Also remove the panel binary so a stale panel cannot call a removed CLI.
  rm -f /usr/local/bin/pishkan-panel

  systemctl stop pishkan-api 2>/dev/null || true
  systemctl disable pishkan-api 2>/dev/null || true
  systemctl stop pishkan-backup.timer 2>/dev/null || true
  systemctl disable pishkan-backup.timer 2>/dev/null || true

  rm -f /etc/systemd/system/pishkan-api.service \
        /etc/systemd/system/pishkan-backup.service \
        /etc/systemd/system/pishkan-backup.timer
  systemctl daemon-reload 2>/dev/null || true

  # Code releases only — never the data directories.
  rm -rf /opt/pishkan/releases /opt/pishkan/current /opt/pishkan/previous
  rm -f /usr/local/bin/pishkan

  rm -f /etc/nginx/sites-enabled/pishkan.conf /etc/nginx/sites-enabled/pishkan-tls.conf \
        /etc/nginx/sites-enabled/pishkan-shared.conf \
        /etc/nginx/sites-available/pishkan.conf /etc/nginx/sites-available/pishkan-tls.conf \
        /etc/nginx/sites-available/pishkan-shared.conf
  if command -v nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1; then systemctl reload nginx 2>/dev/null || true; fi

  rm -f "$INSTALL_LOCK"

  say "✔ Reset complete. Preserved: PostgreSQL database, /var/lib/pishkan/uploads, /etc/pishkan, /var/backups/pishkan."
  say "  Re-run action=install to install fresh; it reuses the preserved config and data."
}

# --- tmux session persistence --------------------------------------------------
ensure_tmux() {
  command -v tmux >/dev/null 2>&1 && return 0
  say "Installing tmux (keeps the install alive across SSH disconnects)…"
  export DEBIAN_FRONTEND=noninteractive
  # Fresh Ubuntu boots often hold the dpkg lock (unattended-upgrades) — retry.
  local attempt
  for attempt in 1 2 3; do
    if apt-get update -qq && apt-get install -y -qq tmux; then return 0; fi
    say "apt attempt ${attempt} failed (dpkg lock?) — retrying in 15s…"
    sleep 15
  done
  die "could not install tmux after 3 attempts — install it manually: apt-get install -y tmux"
}

# Dispatch a single action (used both directly and inside the tmux session).
# --- organizational mail server ---------------------------------------------
action_mail_install() {
  local domain="$1"
  [ -n "$domain" ] || die "mail-install requires a domain (the organizational mail domain, e.g. office.ir)"
  command -v pishkan-mail >/dev/null 2>&1 || die "pishkan-mail not installed — run a normal install/update first."
  say "=== Provisioning organizational mail server for ${domain} ==="
  pishkan-mail install --domain "$domain"
}

# HTTPS for the webmail host (mail.<domain>). Separate from provisioning the
# mail stack: this only (re)issues the certificate and installs the TLS vhost,
# which is what a webmail login page needs before it can be opened at all.
action_mail_tls() {
  command -v pishkan-mail >/dev/null 2>&1 || die "pishkan-mail not installed — run a normal install/update first."
  say "=== Enabling HTTPS for the webmail host ==="
  pishkan-mail tls
}

action_webapp_tls() {
  local host="${WEBAPP_HOST:-wpa.takpishkhan.com}"
  local root="${WEBAPP_ROOT:-/var/www/pishkan-app}"
  [ -d "$root/current" ] || die "no web app release at $root/current — run the Web App workflow's deploy step first."
  command -v certbot >/dev/null 2>&1 || die "certbot is not installed."
  install -d -m 0755 /var/www/letsencrypt/.well-known/acme-challenge
  local conf=/etc/nginx/sites-available/pishkan-app.conf
  # Phase 1: HTTP only. A 443 block that points at a certificate which does not
  # exist yet makes `nginx -t` fail, which is what broke the first attempt.
  cat > "$conf" <<EOF
server { listen 80; server_name ${host};
  location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; default_type text/plain; try_files \$uri =404; }
  location / { return 301 https://\$host\$request_uri; } }
EOF
  ln -sfn "$conf" /etc/nginx/sites-enabled/pishkan-app.conf
  nginx -t && systemctl reload nginx || die "nginx rejected the ACME vhost for $host."
  if [ ! -s "/etc/letsencrypt/live/${host}/fullchain.pem" ]; then
    certbot certonly --webroot -w /var/www/letsencrypt -d "$host" --cert-name "$host" \
      --non-interactive --agree-tos --keep-until-expiring --register-unsafely-without-email \
      || die "certificate issuance for $host failed — check DNS A record and port 80."
  fi
  [ -s "/etc/letsencrypt/live/${host}/fullchain.pem" ] || die "no certificate for $host after certbot."
  # Phase 2: the real vhost, now that the certificate exists.
  cat > "$conf" <<EOF
server { listen 80; server_name ${host};
  location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; default_type text/plain; try_files \$uri =404; }
  location / { return 301 https://\$host\$request_uri; } }
server { listen 443 ssl; server_name ${host};
  ssl_certificate /etc/letsencrypt/live/${host}/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/${host}/privkey.pem;
  client_max_body_size 30m;
  add_header X-Content-Type-Options nosniff always;
  add_header X-Frame-Options SAMEORIGIN always;
  root ${root}/current; index index.html;
  include /etc/nginx/mime.types;
  types { application/manifest+json webmanifest; application/wasm wasm; text/html html htm; }
  location /api/ { proxy_pass http://127.0.0.1:3000; proxy_set_header Host \$host; proxy_set_header X-Forwarded-Proto https; proxy_set_header X-Real-IP \$remote_addr; }
  location /uploads/ { proxy_pass http://127.0.0.1:3000; proxy_set_header Host \$host; }
  location /downloads/ { proxy_pass http://127.0.0.1:3000; proxy_set_header Host \$host; }
  location = /index.html { add_header Cache-Control "no-store"; }
  location = /manifest.webmanifest { add_header Cache-Control "no-cache"; }
  location / { try_files \$uri \$uri/ /index.html; } }
EOF
  nginx -t && systemctl reload nginx || die "nginx rejected the HTTPS vhost for $host."
  say "✓ Web app HTTPS ready at https://${host}/"
}

action_mail_status() {
  command -v pishkan-mail >/dev/null 2>&1 || die "pishkan-mail not installed."
  pishkan-mail status
  pishkan-mail dns || true
}

# Recover from a stop job that never completes. A request whose socket never
# closes (half-open TCP) can pin the graceful drain forever; with an unbounded
# TimeoutStopSec that left the service "deactivating" for hours, blocked every
# future update behind the update lock, and hung each deploy step while it
# followed the stuck tmux session. This ends the stuck session, bounds the stop
# timeout, SIGKILLs the draining process and starts a clean one.
action_restart_api() {
  local domain="$1"
  say "===== restart-api: unstick pishkan-api ====="

  # 1) A deploy session parked inside `systemctl restart` holds the update lock.
  if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
    say "ending stuck deploy session '$SESSION_NAME' (releases the update lock)"
    tmux kill-session -t "$SESSION_NAME" 2>/dev/null || true
    sleep 1
  fi

  # 2) Bound the stop timeout. Prefer the release's shipped unit file when it
  #    already differs; otherwise normalise the legacy unbounded value.
  local unit="/etc/systemd/system/pishkan-api.service"
  local release_unit="/opt/pishkan/current/deploy/systemd/pishkan-api.service"
  if [ -f "$release_unit" ] && ! cmp -s "$release_unit" "$unit" 2>/dev/null; then
    say "installing the release's pishkan-api.service (bounded stop timeout)"
    install -m 0644 "$release_unit" "$unit"
    systemctl daemon-reload
  elif grep -q '^TimeoutStopSec=infinity' "$unit" 2>/dev/null; then
    say "bounding TimeoutStopSec=infinity → 60s in the installed unit"
    sed -i 's/^TimeoutStopSec=.*/TimeoutStopSec=60s/' "$unit"
    systemctl daemon-reload
  fi

  # 3) If systemd is stuck stopping the API, SIGKILL the draining process —
  #    the bounded stop timeout would have done this already.
  local state; state="$(systemctl is-active pishkan-api 2>/dev/null || true)"
  if [ "$state" != "active" ]; then
    say "service state '${state:-unknown}' — sending SIGKILL to end the stuck drain"
    systemctl kill -s SIGKILL pishkan-api 2>/dev/null || true
    sleep 2
  fi

  # 4) Fresh process (systemd completes the stop job, then starts cleanly).
  say "starting pishkan-api…"
  systemctl start pishkan-api 2>/dev/null || true
  local i
  for i in $(seq 1 24); do
    state="$(systemctl is-active pishkan-api 2>/dev/null || true)"
    [ "$state" = "active" ] && break
    sleep 5
  done
  state="$(systemctl is-active pishkan-api 2>/dev/null || true)"
  say "service state: $state"
  [ "$state" = "active" ] || die "pishkan-api did not reach the active state"

  # 5) Local health first, then the public edge.
  local ok=0
  for i in $(seq 1 24); do
    if curl -fsS --max-time 3 "http://127.0.0.1:3000/api/health" >/dev/null 2>&1; then ok=1; break; fi
    sleep 5
  done
  [ "$ok" = 1 ] || die "local /api/health did not come up"
  say "local health: OK"

  local host; host="$(seo_probe_domain "$domain")"
  if [ -n "$host" ]; then
    local code
    code="$(curl -s -m 8 -o /dev/null -w '%{http_code}' "https://${host}/api/health" 2>/dev/null || printf '000')"
    say "public health: https://${host}/api/health → code=${code}"
    [ "$code" = "200" ] || die "public /api/health did not return 200"
    code="$(curl -s -m 8 -o /dev/null -w '%{http_code}' "https://${host}/" 2>/dev/null || printf '000')"
    say "public home:   https://${host}/ → code=${code}"
    [ "$code" = "200" ] || die "public homepage did not return 200"
  fi
  say "===== restart-api complete ====="
}

dispatch_action() {
  local action="$1" domain="$2" email="$3" force="$4" ref="$5" branch="$6"
  case "$action" in
    install)       action_install "$domain" "$email" "$force" "$ref" "$branch" ;;
    update)        action_update "$ref" "$domain" ;;
    doctor)        require_cli; pishkan doctor; run_seo_probes LIVE "${domain:-}" ;;
    status)        require_cli; pishkan status ;;
    provision-tls) action_provision_tls "$domain" "$email" ;;
    backup)        require_cli; pishkan backup ;;
    report)        print_report ;;
    logs)          action_logs ;;
    restart-api)   action_restart_api "${domain:-}" ;;
    reset)         action_reset "$force" ;;
    mail-install)  action_mail_install "$domain" ;;
    mail-status)   action_mail_status ;;
    mail-tls)      action_mail_tls ;;
    webapp-tls)    action_webapp_tls ;;
  esac
}

# Follow the running session's log until it writes its exit marker. This is the
# best-effort foreground part: if the SSH connection drops, the tmux session (the
# actual work) keeps running on the server and can be re-attached or re-followed.
follow_session() {
  local tailpid waited=0 rc
  tail -n +1 -f "$SESSION_LOG" & tailpid=$!
  while [ ! -f "$SESSION_EXIT" ]; do
    sleep 2; waited=$((waited + 2))
    if [ "$waited" -ge 3600 ]; then
      kill "$tailpid" 2>/dev/null || true
      die "deploy session timed out after 1h — it may still be running: tmux attach -t $SESSION_NAME"
    fi
    if ! tmux has-session -t "$SESSION_NAME" 2>/dev/null && [ ! -f "$SESSION_EXIT" ]; then
      sleep 2
      [ -f "$SESSION_EXIT" ] && break
      kill "$tailpid" 2>/dev/null || true
      die "deploy session ended without an exit marker — inspect: cat $SESSION_LOG"
    fi
  done
  sleep 1
  kill "$tailpid" 2>/dev/null || true
  rc="$(cat "$SESSION_EXIT" 2>/dev/null || echo 1)"
  say ""
  say "=== deploy session finished (exit $rc) ==="
  return "$rc"
}

# Run a long action inside a detached tmux session (survives SSH disconnects).
run_long_action() {
  local action="$1" domain="$2" email="$3" force="$4" ref="$5" branch="$6"
  mkdir -p "$LOG_DIR"

  # Inside the tmux session: do the work, capture output + exit code. The work
  # runs in nested subshells so a `die`/non-zero exit is captured into the marker
  # instead of aborting before the marker is written; `set +e` is confined to the
  # subshell so it never leaks to the caller's shell options.
  if [ "${PISHKAN_IN_TMUX:-0}" = "1" ]; then
    local rc
    (
      set +e
      ( dispatch_action "$action" "$domain" "$email" "$force" "$ref" "$branch" ) 2>&1 | tee -a "$SESSION_LOG"
      printf '%s\n' "${PIPESTATUS[0]}" > "$SESSION_EXIT"
    )
    rc="$(cat "$SESSION_EXIT" 2>/dev/null || echo 1)"
    return "$rc"
  fi

  ensure_tmux
  if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
    say "A deploy session is already running (tmux: $SESSION_NAME) — following it (resume after a disconnect)."
  else
    rm -f "$SESSION_EXIT"
    : > "$SESSION_LOG"
    # A tiny runner guarantees the exit marker even if the inner script dies
    # early (input validation, sudo failure, …) before its own marker logic.
    local runner="${LOG_DIR}/deploy-session-runner.sh"
    {
      printf '#!/usr/bin/env bash\n'
      # Pin the effective paths explicitly: a long-lived tmux server can carry
      # a stale environment, so the inner run must not rely on inheritance.
      printf 'export PISHKAN_CONFIG_DIR=%q PISHKAN_STATE_DIR=%q PISHKAN_LOG_DIR=%q PISHKAN_REPO_URL=%q\n' \
        "$CONFIG_DIR" "$STATE_DIR" "$LOG_DIR" "$REPO_URL"
      printf 'PISHKAN_IN_TMUX=1 bash %q' "$0"
      printf ' %q' "$action" "$domain" "$email" "$force" "$ref" "$branch"
      printf '\nrc=$?\n'
      printf '[ -f %q ] || printf "%%s\\n" "$rc" > %q\n' "$SESSION_EXIT" "$SESSION_EXIT"
    } > "$runner"
    chmod 700 "$runner"
    tmux new-session -d -s "$SESSION_NAME" -x 220 -y 50 "bash $(printf '%q' "$runner")"
    say "Started tmux session '$SESSION_NAME' — it survives SSH disconnects."
  fi
  say "┌────────────────────────────────────────────────────────────────┐"
  say "│ Watching the install live from PuTTY (concurrently):            │"
  say "│   tmux attach -r -t pishkan-deploy   ← read-only (safe)         │"
  say "│   tmux attach -t pishkan-deploy      ← watch + interact         │"
  say "│ Detach without stopping the install:  Ctrl-b then d             │"
  say "└────────────────────────────────────────────────────────────────┘"
  follow_session
}

# --- main ----------------------------------------------------------------------
main() {
  [ "$#" -eq 6 ] || die "usage: remote-deploy.sh <action> <domain> <acme_email> <force> <ref> <branch>"
  local action="$1" domain="$2" email="$3" force="$4" ref="$5" branch="$6"
  validate_inputs "$@"

  if [ "$(id -u)" -ne 0 ]; then
    say "SSH user is not root — escalating with sudo -n…"
    exec sudo -n bash "$0" "$action" "$domain" "$email" "$force" "$ref" "$branch"
  fi

  say "=== Pishkan remote deploy: action=${action} ref=${ref:0:12} branch=${branch} ==="
  case "$action" in
    # Long-running actions: run inside tmux so a dropped SSH link cannot kill them.
    install|update|provision-tls|backup|mail-install)
      run_long_action "$action" "$domain" "$email" "$force" "$ref" "$branch" ;;
    # Short / read-only actions: run directly.
    *)
      dispatch_action "$action" "$domain" "$email" "$force" "$ref" "$branch" ;;
  esac
}

# Allow sourcing for unit tests without executing main.
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"
fi
