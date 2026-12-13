#!/usr/bin/env bash
# Ensure release APKs contain both the v1 JAR signature and v2 signature.
# AGP may emit a v2-only APK even when its signing config asks for v1; the
# server-side verifier intentionally validates the v1 JAR/CMS chain before it
# publishes an APK. This post-sign step uses the same official keystore, then
# verifies the result before replacing the build output.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <apk-path> <pkcs12-keystore-path>" >&2
  exit 2
fi

apk="$1"
keystore="$2"
[[ -s "$apk" ]] || { echo "APK is missing or empty: $apk" >&2; exit 1; }

sdk_root="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
apksigner="$(command -v apksigner || true)"
if [[ -z "$apksigner" && -n "$sdk_root" ]]; then
  apksigner="$(find "$sdk_root/build-tools" -type f -name apksigner 2>/dev/null | sort -V | tail -n 1 || true)"
fi
[[ -n "$apksigner" ]] || { echo 'Android apksigner was not found.' >&2; exit 1; }

verify_output="$("$apksigner" verify --verbose --print-certs "$apk" 2>&1)" || {
  echo 'apksigner rejected the unsigned/invalid release APK.' >&2
  printf '%s\n' "$verify_output" >&2
  exit 1
}
if grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$verify_output"; then
  echo 'Release APK already has a valid v1 JAR signature.'
  exit 0
fi

[[ -s "$keystore" ]] || { echo "Official signing keystore is missing: $keystore" >&2; exit 1; }
: "${ANDROID_KEYSTORE_PASSWORD:?ANDROID_KEYSTORE_PASSWORD is required to add the v1 signature}"
: "${ANDROID_KEY_PASSWORD:?ANDROID_KEY_PASSWORD is required to add the v1 signature}"
: "${ANDROID_KEY_ALIAS:?ANDROID_KEY_ALIAS is required to add the v1 signature}"

tmp_dir="$(mktemp -d "$(dirname "$apk")/.apksigner.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT
signed_apk="$tmp_dir/$(basename "$apk")"

"$apksigner" sign \
  --ks "$keystore" \
  --ks-type PKCS12 \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --key-pass env:ANDROID_KEY_PASSWORD \
  --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --out "$signed_apk" \
  "$apk"

verify_output="$("$apksigner" verify --verbose --print-certs "$signed_apk" 2>&1)" || {
  echo 'apksigner rejected the APK after adding the v1 signature.' >&2
  printf '%s\n' "$verify_output" >&2
  exit 1
}
if ! grep -Fq 'Verified using v1 scheme (JAR signing): true' <<<"$verify_output"; then
  echo 'The signed APK still does not have the required v1 JAR signature.' >&2
  printf '%s\n' "$verify_output" >&2
  exit 1
fi
if ! grep -Fq 'Verified using v2 scheme (APK Signature Scheme v2): true' <<<"$verify_output"; then
  echo 'The APK lost its v2 signature while adding the v1 signature.' >&2
  printf '%s\n' "$verify_output" >&2
  exit 1
fi

mv -f -- "$signed_apk" "$apk"
echo 'Added and verified v1 JAR signing; v2 signing remains enabled.'
