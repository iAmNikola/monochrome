# Installing Monochrome on Android (sideload)

Every Android APK must be **signed**. You do **not** need a Play Store upload key or a paid developer account to install on your own phone.

## What we ship

GitHub Actions builds:

- `Monochrome-<version>.apk` — **release** build type, signed with the **standard Android debug certificate** (embedded in CI/local Gradle).
- `Monochrome-<version>-debug.apk` — explicit debug variant (same debug cert).

Both install the same way on a Pixel or any Android 7+ device.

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

## Security note

Debug-signed APKs are fine for **personal use**. Do not publish them to strangers as “official” builds if you later move to a private release key — users would need to uninstall before switching certificates.