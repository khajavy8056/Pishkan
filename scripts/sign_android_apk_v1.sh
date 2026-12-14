#!/usr/bin/env bash
# Ensure release APKs have valid v1/v2 signatures from the pinned official key.
# Some Android build-tools versions leave an already-v2-signed APK v2-only even
# when asked to add v1. Remove stale JAR metadata, create a fresh v1 signature
# with jarsigner, restore APK alignment, then add the APK (v2) signature.
set -Eeuo pipefail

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

trap 'status=$?; report_error "Unexpected APK signing helper failure" "line ${BASH_LINENO[0]:-unknown}: ${BASH_COMMAND} (exit $status)"; exit "$status"' ERR

[[ -s "$apk" ]] || fail 'Release APK missing' "APK is missing or empty: $apk"
[[ -s "$pin_file" ]] || fail 'Official signing pin missing' "SHA-256 certificate pin is missing or empty: $pin_file"

expected_signer="$(tr -d ':[:space:]' < "$pin_file" | tr '[:upper:]' '[:lower:]')"
[[ "$expected_signer" =~ ^[a-f0-9]{64}$ ]] || \
  fail 'Official signing pin invalid' "Expected a 64-character SHA-256 fingerprint in $pin_file."

sdk_root="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
find_android_tool() {
  local tool="$1"
  local path
  path="$(command -v "$tool" || true)"
  if [[ -z "$path" && -n "$sdk_root" ]]; then
    path="$(find "$sdk_root/build-tools" -type f -name "$tool" 2>/dev/null | sort -V | tail -n 1 || true)"
  fi
  printf '%s' "$path"
}

apksigner="$(find_android_tool apksigner)"
[[ -n "$apksigner" ]] || \
  fail 'Android apksigner not found' "apksigner was not found in PATH or under the Android SDK build-tools directory."

verify_apk() {
  local path="$1"
  local label="$2"
  local output_var="$3"
  local output
  if ! output="$("$apksigner" verify --verbose --print-certs --min-sdk-version 21 "$path" 2>&1)"; then
    fail 'Release APK verification failed' "apksigner verify rejected $(basename "$path") ($label): $output"
  fi
  printf -v "$output_var" '%s' "$output"
}

verified_signers() {
  local output="$1"
  local -a signers=()
  mapfile -t signers < <(
    grep -E '^(V[0-9]+([.][0-9]+)? )?Signer( #[0-9]+)?(:)? certificate SHA-256 digest:' <<<"$output" \
      | sed 's/.*digest:[[:space:]]*//' \
      | tr -d ':' \
      | sed 's/[[:space:]]//g' \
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

verify_apk "$apk" 'before post-sign' verify_output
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

jarsigner="$(command -v jarsigner || true)"
if [[ -z "$jarsigner" && -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/jarsigner" ]]; then
  jarsigner="$JAVA_HOME/bin/jarsigner"
fi
[[ -n "$jarsigner" ]] || \
  fail 'JDK jarsigner not found' 'The JDK jarsigner tool is required to create the v1 JAR signature.'
zipalign="$(find_android_tool zipalign)"
[[ -n "$zipalign" ]] || \
  fail 'Android zipalign not found' 'zipalign was not found in PATH or under the Android SDK build-tools directory.'
python3_bin="$(command -v python3 || true)"
[[ -n "$python3_bin" ]] || \
  fail 'Python 3 not found' 'Python 3 is required to clear stale JAR-signature entries before signing.'
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
stripper="$script_dir/strip_android_apk_v1.py"
[[ -s "$stripper" ]] || \
  fail 'APK signature preparation helper missing' "APK v1 signature cleaner was not found: $stripper"

tmp_dir=""
if ! tmp_dir="$(mktemp -d "$(dirname "$apk")/.apksigner.XXXXXX" 2>&1)"; then
  fail 'Could not create signing workspace' "$tmp_dir"
fi
trap 'rm -rf -- "$tmp_dir"' EXIT
base_name="$(basename "$apk" .apk)"
stripped_apk="$tmp_dir/$base_name.stripped.apk"
jar_signed_apk="$tmp_dir/$base_name.v1.apk"
aligned_apk="$tmp_dir/$base_name.aligned.apk"
signed_apk="$tmp_dir/$base_name.signed.apk"

echo "Adding official v1/v2 signature to $(basename "$apk")."
strip_output=""
if ! strip_output="$("$python3_bin" "$stripper" "$apk" "$stripped_apk" 2>&1)"; then
  fail 'Could not clear stale APK JAR signatures' "Preparing $(basename "$apk") for v1 signing failed: $strip_output"
fi
[[ -s "$stripped_apk" ]] || \
  fail 'APK signature preparation produced no output' "The signature cleaner did not create a prepared APK for $(basename "$apk")."
jar_sign_output=""
if ! jar_sign_output="$("$jarsigner" \
  -keystore "$keystore" \
  -storetype PKCS12 \
  -storepass:env ANDROID_KEYSTORE_PASSWORD \
  -keypass:env ANDROID_KEY_PASSWORD \
  -digestalg SHA-256 \
  -sigalg SHA256withRSA \
  -signedjar "$jar_signed_apk" \
  "$stripped_apk" "$ANDROID_KEY_ALIAS" 2>&1)"; then
  fail 'jarsigner could not add the v1 signature' "JAR signing $(basename "$apk") failed: $jar_sign_output"
fi
[[ -s "$jar_signed_apk" ]] || \
  fail 'jarsigner produced no output' "jarsigner did not create a v1-signed APK for $(basename "$apk")."
verify_apk "$jar_signed_apk" 'after jarsigner' jar_verify_output
if ! grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$jar_verify_output"; then
  fail 'jarsigner output is missing a valid v1 signature' "$(basename "$apk") is still v1-unsigned after jarsigner: $jar_verify_output"
fi

zipalign_output=""
if ! zipalign_output="$("$zipalign" -f -P 16 4 "$jar_signed_apk" "$aligned_apk" 2>&1)"; then
  fail 'zipalign could not prepare signed APK' "Alignment of $(basename "$apk") failed: $zipalign_output"
fi
[[ -s "$aligned_apk" ]] || \
  fail 'zipalign produced no output' "zipalign did not create an aligned APK for $(basename "$apk")."
verify_apk "$aligned_apk" 'after zipalign' aligned_verify_output
if ! grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$aligned_verify_output"; then
  fail 'zipalign invalidated the v1 signature' "$(basename "$apk") lost its v1 signature after zipalign: $aligned_verify_output"
fi

apksigner_output=""
if ! apksigner_output="$("$apksigner" sign \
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
  "$aligned_apk" 2>&1)"; then
  fail 'apksigner could not add the v2 signature' "APK signing $(basename "$apk") failed: $apksigner_output"
fi
[[ -s "$signed_apk" ]] || \
  fail 'apksigner produced no output' "apksigner did not create a v2-signed APK for $(basename "$apk")."

verify_apk "$signed_apk" 'after post-sign' verify_output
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
    "Expected signer SHA-256: $expected_signer; observed signer(s): ${signer_fingerprints[*]:-none}; v1=$has_v1_signature; v2=$has_v2_signature; jarsigner output: ${jar_sign_output:-<empty>}; zipalign output: ${zipalign_output:-<empty>}; apksigner output: ${apksigner_output:-<empty>}; verification output: $verify_output"
fi
if [[ "$has_v1_signature" != true ]]; then
  fail 'Release APK is missing v1 JAR signing' \
    "$(basename "$apk") still lacks a valid v1 JAR signature; jarsigner output: ${jar_sign_output:-<empty>}; apksigner output: ${apksigner_output:-<empty>}; verification output: $verify_output"
fi
if [[ "$has_v2_signature" != true ]]; then
  fail 'Release APK is missing v2 signing' \
    "$(basename "$apk") lacks a valid v2 signature after signing; apksigner output: ${apksigner_output:-<empty>}; verification output: $verify_output"
fi

if ! mv -f -- "$signed_apk" "$apk"; then
  fail 'Could not install signed APK' "Failed to replace $(basename "$apk") with its verified signed output."
fi
echo 'Added and verified v1/v2 signing with the pinned official certificate.'
