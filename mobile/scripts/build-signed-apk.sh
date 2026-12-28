#!/usr/bin/env bash
# build-signed-apk.sh — the signed Android release (AASC-22, AASC-35).
#
# Builds the shell, syncs Capacitor with the release flags (AASC_RELEASE=1: no web inspector,
# no debug logging), then builds the release APK (sideload) and the app bundle (Google Play), both signed
# with the upload key and both checked against its certificate. The key stays outside the repository; its password is read from the macOS Keychain and never printed.
#
#   mobile/scripts/build-signed-apk.sh
#   → mobile/android/app/build/outputs/apk/release/app-release.apk
#   → mobile/android/app/build/outputs/bundle/release/app-release.aab
#
# Settings (defaults in brackets):
#   AASC_UPLOAD_STORE_FILE  [~/.aasc/android/aasc-upload.jks]
#   AASC_UPLOAD_KEY_ALIAS   [aasc-upload]
#   AASC_UPLOAD_CERT_SHA256 [the AASC-35 upload certificate]
#   Keychain item           service "AASC Android upload key", account "aasc-upload"
#   JAVA_HOME               [/opt/homebrew/opt/openjdk]
#   ANDROID_HOME            [/opt/homebrew/share/android-commandlinetools]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # mobile/
export AASC_UPLOAD_STORE_FILE="${AASC_UPLOAD_STORE_FILE:-$HOME/.aasc/android/aasc-upload.jks}"
export AASC_UPLOAD_KEY_ALIAS="${AASC_UPLOAD_KEY_ALIAS:-aasc-upload}"
# The certificate every signed build must carry (RELEASE.md §2); not a secret.
cert_sha256="${AASC_UPLOAD_CERT_SHA256:-A4:D2:4E:BC:7B:47:22:22:41:F5:BB:55:4C:32:CD:A9:B2:C0:47:92:BC:CA:C1:6D:38:15:96:57:34:0B:CA:8D}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk}"
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"

if [[ ! -f "$AASC_UPLOAD_STORE_FILE" ]]; then
  echo "No upload key at $AASC_UPLOAD_STORE_FILE (see AASC-35)." >&2
  exit 1
fi
if ! AASC_UPLOAD_STORE_PASSWORD="$(security find-generic-password -s 'AASC Android upload key' -a aasc-upload -w 2>/dev/null)"; then
  echo "No Keychain item 'AASC Android upload key' / aasc-upload (see AASC-35)." >&2
  exit 1
fi
export AASC_UPLOAD_STORE_PASSWORD

cd "$here"
npm run -s shell:build
AASC_RELEASE=1 npx cap sync android
(cd android && ./gradlew assembleRelease bundleRelease)

out="$here/android/app/build/outputs"
apk="$out/apk/release/app-release.apk"
aab="$out/bundle/release/app-release.aab"
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)"

# "AB:CD…" or "abcd…" → "abcd…"
plain_hex() { tr -d ':' | tr '[:upper:]' '[:lower:]'; }

# check_signer <file>: the signature holds and the signer is the upload certificate, or the script stops.
# A bundle has only a jar signature, which apksigner can't read; jarsigner exits 0 on an unsigned file, so its words count.
check_signer() {
  local file="$1" signer checked
  if [[ "$file" == *.aab ]]; then
    checked="$("$JAVA_HOME/bin/jarsigner" -J-Duser.language=en -verify "$file" 2>&1)" || { echo "$checked" >&2; exit 1; }
    if [[ "$checked" != *"jar verified"* || "$checked" == *"unsigned entries"* ]]; then
      echo "Not signed, or changed after signing: $file" >&2
      exit 1
    fi
    signer="$("$JAVA_HOME/bin/keytool" -J-Duser.language=en -printcert -jarfile "$file" | awk '/SHA256:/ && !seen++ { print $2 }')"
  else
    signer="$("$build_tools/apksigner" verify --print-certs "$file" | awk '/certificate SHA-256 digest/ && !seen++ { print $NF }')"
  fi
  if [[ "$(plain_hex <<<"$signer")" != "$(plain_hex <<<"$cert_sha256")" ]]; then
    echo "Wrong signer on $file: ${signer:-none}" >&2
    exit 1
  fi
  echo "Signed: $file"
}

check_signer "$apk"
check_signer "$aab"
echo "Certificate SHA-256: $cert_sha256"
echo "Note: the next debug build needs 'npx cap sync android' first (the release sync turned the inspector off)."
