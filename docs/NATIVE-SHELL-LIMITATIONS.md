# Capacitor native shell — known limitations (Android / iOS)

Applies to the sideload **Android APK** (`st.monochrome.app`) and future **iOS** builds using the same web bundle.

## Playback verification (Turnstile)

- Streaming requires a **playback session** (`POST https://apiv2.monochrome.st/session` after Cloudflare Turnstile).
- **Android** runs Turnstile in a native dialog WebView with base URL `https://monochrome.st/` (`PlaybackChallenge` plugin). Turnstile does not work on `https://localhost`.
- **iOS** (when added): copy `capacitor-plugins/playback-challenge/ios/PlaybackChallengePlugin.swift` into the Xcode app target and register the plugin (see file header). Until then, iOS Capacitor builds may not pass verification.

## Audio on Android

- **Web Audio / EQ / binaural DSP / visualizer** are **not** applied to **catalog streams** — audio plays through the plain `<audio>` element (avoids silent playback when `AudioContext` stays suspended after the challenge dialog).
- **Crossfade** between streamed tracks is **disabled** on Android for the same reason (crossfade depends on the Web Audio graph).
- **Volume** and **replay gain** still apply via the media element’s `volume` property.
- **Downloaded / local (SAF) files** are unchanged; future work may add native FFmpeg + offline playback paths.

## Streaming quality

- First launch on Android defaults to **High (AAC)** if no saved quality. A one-time migration lowers existing **Lossless** prefs to **High** (FLAC in WebView is unreliable).

## Not in scope on native shell

- Monochrome cloud accounts (local-only shell).
- Settings → **Instances** tab (UI not wired in upstream layout).
- Desktop-style **offline.js** (Tauri) — Android download library is separate roadmap work.

See [ANDROID-ROADMAP.md](ANDROID-ROADMAP.md) for implementation phases.