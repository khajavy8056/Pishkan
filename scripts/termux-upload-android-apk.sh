#!/data/data/com.termux/files/usr/bin/bash
# Upload the newest/selected APK from Downloads/appAndroid to this Pishkan
# server. The large file travels directly from the phone to the server; it is
# never committed to or uploaded to GitHub.
set -Eeuo pipefail

APK_DIR="${APK_DIR:-$HOME/storage/downloads/appAndroid}"
REMOTE_STAGE_NAME='.pishkan-android-latest.apk.upload'
REMOTE_DIR='/var/lib/pishkan/downloads'
REMOTE_NAME='pishkan-android-latest.apk'

fail() {
  printf 'خطا: %s\n' "$*" >&2
  exit 1
}

for command_name in rsync ssh sha256sum awk wc od tr du; do
  command -v "$command_name" >/dev/null 2>&1 || fail "دستور $command_name نصب نیست؛ در Termux اجرا کنید: pkg install rsync openssh coreutils"
done

[[ -d "$APK_DIR" ]] || fail "پوشهٔ APK پیدا نشد: $APK_DIR (ابتدا termux-setup-storage را اجرا کنید و فایل را در Downloads/appAndroid بگذارید)."

shopt -s nullglob nocaseglob
apk_files=("$APK_DIR"/*.apk)
((${#apk_files[@]} > 0)) || fail "هیچ فایل APK در $APK_DIR پیدا نشد."

if ((${#apk_files[@]} == 1)); then
  APK_FILE="${apk_files[0]}"
else
  mapfile -t sorted_apks < <(ls -1t -- "${apk_files[@]}")
  printf 'چند APK پیدا شد؛ فایل درست را انتخاب کنید (۱ جدیدترین فایل است):\n'
  for index in "${!sorted_apks[@]}"; do
    size=$(du -h -- "${sorted_apks[$index]}" | awk '{print $1}')
    printf '  %d) %s (%s)\n' "$((index + 1))" "$(basename -- "${sorted_apks[$index]}")" "$size"
  done
  read -r -p 'شمارهٔ فایل [1]: ' selection
  selection="${selection:-1}"
  [[ "$selection" =~ ^[0-9]+$ ]] || fail 'شمارهٔ انتخاب‌شده معتبر نیست.'
  ((selection >= 1 && selection <= ${#sorted_apks[@]})) || fail 'شمارهٔ انتخاب‌شده در فهرست نیست.'
  APK_FILE="${sorted_apks[$((selection - 1))]}"
fi

[[ -f "$APK_FILE" && -r "$APK_FILE" ]] || fail "فایل خواندنی نیست: $APK_FILE"
file_size=$(wc -c < "$APK_FILE" | tr -d '[:space:]')
((file_size >= 1048576)) || fail 'حجم فایل کمتر از 1 مگابایت است؛ فایل APK کامل به نظر نمی‌رسد.'
signature=$(od -An -tx1 -N4 "$APK_FILE" | tr -d '[:space:]')
[[ "$signature" == '504b0304' ]] || fail 'سرآغاز فایل معتبر نیست؛ مطمئن شوید فایل .apk امضاشده (نه AAB یا ZIP) را انتخاب کرده‌اید.'

printf '\nفایل انتخاب‌شده: %s\n' "$(basename -- "$APK_FILE")"
printf 'حجم: %s بایت\n' "$file_size"
LOCAL_SHA=$(sha256sum "$APK_FILE" | awk '{print $1}')
printf 'SHA-256: %s\n\n' "$LOCAL_SHA"

read -r -p 'مقصد SSH (مثلاً user@your-server.example): ' REMOTE_HOST
[[ -n "$REMOTE_HOST" ]] || fail 'مقصد SSH خالی است.'
read -r -p 'درگاه SSH [22]: ' SSH_PORT
SSH_PORT="${SSH_PORT:-22}"
[[ "$SSH_PORT" =~ ^[0-9]{1,5}$ ]] || fail 'درگاه SSH باید عدد باشد.'
((SSH_PORT >= 1 && SSH_PORT <= 65535)) || fail 'درگاه SSH خارج از بازهٔ مجاز است.'

printf '\nدر حال انتقال مستقیم به سرور؛ درصد، حجم منتقل‌شده، سرعت و زمان باقی‌مانده در نوار زیر نمایش داده می‌شود.\n'
rsync -av --partial --append-verify --human-readable --info=progress2 \
  -e "ssh -p $SSH_PORT" \
  -- "$APK_FILE" "${REMOTE_HOST}:~/${REMOTE_STAGE_NAME}"

REMOTE_SHA=$(ssh -p "$SSH_PORT" "$REMOTE_HOST" "sha256sum ~/${REMOTE_STAGE_NAME}" | awk '{print $1}')
[[ "$REMOTE_SHA" == "$LOCAL_SHA" ]] || fail 'SHA-256 فایل روی سرور با فایل گوشی برابر نیست؛ فایل منتشر نشد.'
printf '\nهش فایل روی گوشی و سرور یکسان است. اکنون فایل با جایگزینی اتمیک منتشر می‌شود.\n'

# sudo may request the server password, so keep a pseudo-terminal allocated.
ssh -t -p "$SSH_PORT" "$REMOTE_HOST" "sh -s -- '$LOCAL_SHA' '$REMOTE_STAGE_NAME'" <<'REMOTE_SCRIPT'
set -eu
expected_sha="$1"
stage="$HOME/$2"
remote_dir='/var/lib/pishkan/downloads'
remote_name='pishkan-android-latest.apk'
helper='/opt/pishkan/current/scripts/lib/sync_android_release.py'

[ -f "$stage" ] || { echo 'فایل موقت انتقال روی سرور پیدا نشد.' >&2; exit 1; }
trap 'rm -f -- "$stage"' EXIT
staged_sha=$(sha256sum "$stage" | awk '{print $1}')
[ "$staged_sha" = "$expected_sha" ] || { echo 'هش فایل موقت انتقال تغییر کرده است.' >&2; exit 1; }
[ -f "$helper" ] || { echo 'ابزار اعتبارسنجی APK روی سرور موجود نیست؛ ابتدا سرور را به نسخهٔ جدید به‌روزرسانی کنید.' >&2; exit 1; }

if [ "$(id -u)" -eq 0 ]; then
  privileged() { "$@"; }
else
  command -v sudo >/dev/null 2>&1 || { echo 'برای نصب در مسیر سرور، ورود root یا sudo لازم است.' >&2; exit 1; }
  sudo -v
  privileged() { sudo "$@"; }
fi

# The shared verifier checks the official certificate, JAR signature, Android
# package/version and monotonic versionCode, then atomically publishes only a
# newer APK. It never installs the upload when any check fails.
privileged python3 "$helper" \
  --release-dir /opt/pishkan/current \
  --destination "$remote_dir" \
  --local-apk "$stage"
final_sha=$(privileged sha256sum "$remote_dir/$remote_name" | awk '{print $1}')
[ "$final_sha" = "$expected_sha" ] || {
  rm -f "$stage"
  echo 'فایل رسمی ارسالی از نسخهٔ روی سرور جدیدتر نبود یا بررسی نهایی هش ناموفق بود؛ فایل قبلی دست‌نخورده ماند.' >&2
  exit 1
}
rm -f "$stage"
printf '\nانتشار کامل شد.\nمسیر سرور: %s/%s\nSHA-256: %s\n' "$remote_dir" "$remote_name" "$final_sha"
REMOTE_SCRIPT

printf '\nنشانی ثابت مشتریان: https://دامنه-سامانه-شما/downloads/%s\n' "$REMOTE_NAME"
printf 'برای بررسی پاسخ سرور: curl -I https://دامنه-سامانه-شما/downloads/%s\n' "$REMOTE_NAME"
