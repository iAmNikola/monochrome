# Android APK — known limitations

Applies to the sideload **Android APK** (`st.monochrome.app`), not the desktop web app at monochrome.st.

## Playback verification (Turnstile)

- Streaming requires a **playback session** (`POST https://apiv2.monochrome.st/session` after Cloudflare Turnstile).
- Turnstile does not run on `https://localhost` inside the WebView. The **PlaybackChallenge** native plugin loads `challenge.html` with base URL `https://monochrome.st/` in a short dialog.

## Audio

- **Web Audio / EQ / binaural DSP / visualizer** are **not** applied to **catalog streams** — playback uses the plain `<audio>` element so audio stays audible after the challenge dialog (suspended `AudioContext` was causing silence).
- **Crossfade** between streamed tracks is **disabled** on Android (depends on Web Audio).
- **Volume** and **replay gain** still apply via the media element `volume`.
- **Downloaded / local (SAF) files** use the same player paths as the web app where supported.

## Streaming quality

- On first launch, unset quality defaults to **High (AAC)**. A one-time migration moves an existing **Lossless** preference to **High** (FLAC in WebView is unreliable).

## Settings on Android

- **Settings → Streaming** — API instances list (defaults to official `apiv2.monochrome.st`; you normally leave this alone).
- **Settings → Audio** — crossfade and device sync are labeled and disabled where they do not apply; EQ/visualizer notes explain streaming limits.
- Header **account** menu explains local-first use and links to Settings (no Monochrome cloud login on Android).

## Not on Android shell yet

- Monochrome cloud accounts and cross-device sync.
- Desktop **offline.js** (Tauri) — native download library is separate work.

See [ANDROID-ROADMAP.md](ANDROID-ROADMAP.md).