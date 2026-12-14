#!/usr/bin/env bash
# Ensure release APKs have valid v1/v2 signatures from the pinned official key.
# AGP may emit a v2-only APK even when its signing config asks for v1; the
# server-side verifier validates the v1 JAR/CMS chain before publication. This
# post-sign step uses the official keystore and checks the certificate pin.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <apk-path> <pkcs12-keystore-path> <sha256-pin-file>" >&2
  exit 2
fi

apk="$1"
keystore="$2"
pin_file="$3"

redact_secrets() {
  local detail="$1"
  local secret

  for secret in \
    "${ANDROID_KEYSTORE_PASSWORD:-}" \
    "${ANDROID_KEY_PASSWORD:-}" \
    "${ANDROID_KEY_ALIAS:-}"; do
    [[ -n "$secret" ]] || continue
    detail="${detail//"$secret"/[REDACTED]}"
  done
  printf '%s' "$detail"
}

report_error() {
  local title="$1"
  local detail
  detail="$(redact_secrets "$2")"
  detail="${detail:0:1800}"
  detail="${detail//%/%25}"
  detail="${detail//$'\r'/%0D}"
  detail="${detail//$'\n'/%0A}"
  printf '::error title=%s::%s\n' "$title" "$detail"
}

fail() {
  local title="$1"
  shift
  local detail
  detail="$(redact_secrets "$*")"
  printf '%s\n' "$detail" >&2
  report_error "$title" "$detail"
  exit 1
}

[[ -s "$apk" ]] || fail 'Release APK missing' "APK is missing or empty: $apk"
[[ -s "$pin_file" ]] || fail 'Official signing pin missing' "SHA-256 certificate pin is missing or empty: $pin_file"

expected_signer="$(tr -d ':[:space:]' < "$pin_file" | tr '[:upper:]' '[:lower:]')"
[[ "$expected_signer" =~ ^[a-f0-9]{64}$ ]] || \
  fail 'Official signing pin invalid' "Expected a 64-character SHA-256 fingerprint in $pin_file."

sdk_root="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
apksigner="$(command -v apksigner || true)"
if [[ -z "$apksigner" && -n "$sdk_root" ]]; then
  apksigner="$(find "$sdk_root/build-tools" -type f -name apksigner 2>/dev/null | sort -V | tail -n 1 || true)"
fi
[[ -n "$apksigner" ]] || \
  fail 'Android apksigner not found' "apksigner was not found in PATH or under the Android SDK build-tools directory."

verify_apk() {
  local path="$1"
  local label="$2"
  local output
  if ! output="$("$apksigner" verify --verbose --print-certs "$path" 2>&1)"; then
    fail 'Release APK verification failed' "apksigner verify rejected $(basename "$path") ($label): $output"
  fi
  printf '%s' "$output"
}

verified_signers() {
  local output="$1"
  local -a signers=()
  mapfile -t signers < <(
    grep -E '^(V[0-9]+([.][0-9]+)? )?Signer( #[0-9]+)?(:)? certificate SHA-256 digest:' <<<"$output" \
      | sed 's/.*digest:[[:space:]]*//' \
      | tr -d ':' \
      | tr -d '[:space:]' \
      | tr '[:upper:]' '[:lower:]' \
      | sort -u || true
  )
  if [[ "${#signers[@]}" -gt 0 ]]; then
    printf '%s\n' "${signers[@]}"
  fi
}

has_required_signatures() {
  local output="$1"
  grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$output" \
    && grep -Fq 'Verified using v2 scheme (APK Signature Scheme v2): true' <<<"$output"
}

verify_output="$(verify_apk "$apk" 'before post-sign')"
if has_required_signatures "$verify_output"; then
  mapfile -t signer_fingerprints < <(verified_signers "$verify_output")
  if [[ "${#signer_fingerprints[@]}" -eq 1 && "${signer_fingerprints[0]}" == "$expected_signer" ]]; then
    echo 'Release APK already has valid v1/v2 signatures from the pinned official certificate.'
    exit 0
  fi
fi

[[ -s "$keystore" ]] || \
  fail 'Official signing keystore missing' "Official signing keystore is missing or empty: $keystore"
for required_env in ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_PASSWORD ANDROID_KEY_ALIAS; do
  [[ -n "${!required_env:-}" ]] || \
    fail 'Android signing secret missing' "$required_env is required to add the official v1/v2 signature."
done

tmp_dir=""
if ! tmp_dir="$(mktemp -d "$(dirname "$apk")/.apksigner.XXXXXX" 2>&1)"; then
  fail 'Could not create signing workspace' "$tmp_dir"
fi
trap 'rm -rf -- "$tmp_dir"' EXIT
signed_apk="$tmp_dir/$(basename "$apk")"

echo "Adding official v1/v2 signature to $(basename "$apk")."
sign_output=""
if ! sign_output="$("$apksigner" sign \
  --verbose \
  --ks "$keystore" \
  --ks-type PKCS12 \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --key-pass env:ANDROID_KEY_PASSWORD \
  --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --min-sdk-version 21 \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled false \
  --out "$signed_apk" \
  "$apk" 2>&1)"; then
  fail 'apksigner could not sign release APK' "Signing $(basename "$apk") failed: $sign_output"
fi
[[ -s "$signed_apk" ]] || \
  fail 'apksigner produced no output' "apksigner did not create a signed APK for $(basename "$apk")."

verify_output="$(verify_apk "$signed_apk" 'after post-sign')"
has_v1_signature=false
has_v2_signature=false
if grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$verify_output"; then
  has_v1_signature=true
fi
if grep -Fq 'Verified using v2 scheme (APK Signature Scheme v2): true' <<<"$verify_output"; then
  has_v2_signature=true
fi
mapfile -t signer_fingerprints < <(verified_signers "$verify_output")

if [[ "${#signer_fingerprints[@]}" -ne 1 || "${signer_fingerprints[0]}" != "$expected_signer" ]]; then
  fail 'Release APK signer is not the pinned official key' \
    "Expected signer SHA-256: $expected_signer; observed signer(s): ${signer_fingerprints[*]:-none}; v1=$has_v1_signature; v2=$has_v2_signature; apksigner sign output: ${sign_output:-<empty>}; verification output: $verify_output"
fi
if [[ "$has_v1_signature" != true ]]; then
  fail 'Release APK is missing v1 JAR signing' \
    "$(basename "$apk") still lacks a valid v1 JAR signature; apksigner sign output: ${sign_output:-<empty>}; verification output: $verify_output"
fi
if [[ "$has_v2_signature" != true ]]; then
  fail 'Release APK is missing v2 signing' \
    "$(basename "$apk") lacks a valid v2 signature after signing; apksigner sign output: ${sign_output:-<empty>}; verification output: $verify_output"
fi

if ! mv -f -- "$signed_apk" "$apk"; then
  fail 'Could not install signed APK' "Failed to replace $(basename "$apk") with its verified signed output."
fi
echo 'Added and verified v1/v2 signing with the pinned official certificate.'
