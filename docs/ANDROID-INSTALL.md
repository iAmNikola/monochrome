# Installing Monochrome on Android (sideload)

Every Android APK must be **signed**. You do **not** need a Play Store upload key or a paid developer account to install on your own phone.

## What we ship

GitHub Actions builds:

- `Monochrome-<version>.apk` — the one to install. Tagged releases after `v2.5.1-android.11` are signed with one permanent key, so they install as updates.
- `Monochrome-<version>-debug.apk` — for debugging. Signed with a throwaway key that differs in every build, so it can't update another install.

## Install on Google Pixel 9

### Option A — USB (`adb`)

1. Enable **Developer options** → **USB debugging**.
2. Connect the phone and accept the debugging prompt.
3. Download the APK from the repo **Releases** tab (or from a workflow artifact).
4. Install:

```bash
adb install -r Monochrome-v1.0.0.apk
```

Use `-r` to replace an existing install.

### Option B — Download on the phone

1. Open the GitHub Releases page in Chrome on the phone.
2. Download the `.apk`.
3. When prompted, allow Chrome to install unknown apps (one-time per browser).
4. Open the downloaded file and tap **Install**.

## Updating

Install a newer APK over the old one (`adb install -r` or tap the new file).  
`applicationId` stays `st.monochrome.app`, so data in app-private storage is kept.

Releases up to `v2.5.1-android.11` each had a different key. Moving from one of those needs a last uninstall, which deletes the app's data.

## Local build (NixOS)

```bash
# Web only
nix-shell shell-web.nix --run 'bun install && bun run build && bunx cap sync android'

# Web + Android SDK + Gradle
nix-shell --run 'bun run build && bunx cap sync android && cd android && ./gradlew assembleDebug'
```

APK output:

`android/app/build/outputs/apk/debug/app-debug.apk`

First `nix-shell` (full `shell.nix`) downloads the Android SDK and accepts Google’s license via `android_sdk.accept_license` in the flake import.

## Signing key

The release workflow reads two repository secrets: `ANDROID_KEYSTORE_BASE64` (a PKCS12 keystore with the alias `monochrome`) and `ANDROID_KEYSTORE_PASSWORD`. Tagged builds fail without the keystore. Never commit the key, and keep a backup: if it is lost, every later release needs an uninstall.
