# Monochrome Android — implementation roadmap

**Owner:** Agent-led implementation on fork `iAmNikola/monochrome`  
**Last updated:** 2026-12-25  
**Status:** Active — phases executed in order unless noted as parallel-safe.

This document is the single source of truth for turning Monochrome into a **sideloadable Android APK**, built on **GitHub-hosted Actions runners**, published to the repo **Releases** tab, with **local-first** playback/downloads and **Last.fm scrobbling**. No Monochrome cloud accounts; no server-side user data storage beyond streaming APIs and Last.fm.

**Native shell behavior (playback, EQ, crossfade, quality):** see [NATIVE-SHELL-LIMITATIONS.md](NATIVE-SHELL-LIMITATIONS.md).

---

## Goals (acceptance)

| # | Requirement | Done when |
|---|-------------|-----------|
| G1 | APK appears on GitHub **Releases** from CI | Tag `v*` or manual dispatch produces signed `Monochrome-*.apk` asset |
| G2 | Last.fm scrobbling | Now playing + scrobble per [Last.fm scrobbling rules](https://www.last.fm/api/scrobbling); offline queue retries |
| G3 | Stream + download with cover/metadata | Same UX as web downloads; cover art + tags on disk |
| G4 | Post-download transcode | Lossless/FLAC (and other large sources) → **MP3 192 kbps** on device before persisting library file |
| G5 | Play downloaded tracks offline | Queue/player resolves `file://` / app storage URIs |
| G6 | 90-day retention | Tracks not **played** in ~90 days auto-deleted (audio + cover + index); user-configurable later |
| G7 | External local library | Scan/play audio under user-granted folders (SAF), not only app downloads |
| G8 | No in-app Monochrome accounts | PocketBase/OAuth/profile sync **disabled** on Android native build; settings stay local |
| G9 | Dev on NixOS | `shell.nix` provides Node 22, JDK 21, Android cmdline tools for local `cap sync` / debug builds |

---

## Current codebase snapshot (baseline)

> Historical: this describes the repo before the work started. See the progress log for the current state.

- **Stack:** Vite 7 SPA + PWA; Capacitor **8.x** dependencies already in `package.json` (`@capacitor/android`, `@capgo/capacitor-media-session`, etc.).
- **Missing:** No `capacitor.config.*`, no `android/` Gradle project in repo (must be generated and committed).
- **Android hooks (JS):** `BackgroundAudio` plugin registration, `AndroidDownload.saveDownload` bridge in `download-utils.ts`, Capacitor media session in `player.js`.
- **Last.fm:** Full `LastFMScrobbler` in `js/lastfm.js` (token + mobile session auth, signature, timers) wired via `multi-scrobbler.js`.
- **Transcode (web):** `@ffmpeg/ffmpeg` WASM in `js/ffmpeg.js` + formats in `js/ffmpegFormats.ts` (MP3 128/256/320 — **no 192 preset yet**).
- **Offline library (desktop):** `js/offline.js` is **Tauri-only** (`__TAURI_INTERNALS__`); Android needs a parallel storage backend.
- **Local files (web):** File System Access API folder scan in `app.js`; Android needs **Storage Access Framework** bridge.
- **CI:** `.github/workflows/desktop-build.yml.redundant` (Neutralino); **no Android workflow yet**.

**Strategic choice:** **Capacitor shell around existing web UI** — smallest diff, reuses player/downloads/scrobbler logic. Native Kotlin is limited to plugins (storage, FFmpeg, SAF, background audio, optional WorkManager).

---

## Research conclusions (frozen decisions)

### Android packaging

| Topic | Decision | Rationale |
|-------|----------|-----------|
| Shell | **Capacitor 8** | Already integrated in JS; community path for Vite apps |
| JDK | **21** (Temurin) | Capacitor 8 Android module targets Java 21 |
| Node CI | **22+** | Capacitor CLI 8 requirement |
| Artifact for Releases | **APK** (`assembleRelease`) | User asked for Releases APK, not Play AAB |
| Runner | **`ubuntu-latest` only** | No self-hosted runners |
| Min/target SDK | **min 24 / target 35** | Align with maintained FFmpegKit builds |

### GitHub Actions (best practices applied)

1. **Split jobs:** `build-web` (Bun/npm) → upload `dist/` artifact → `build-android` (Java + Gradle) → `publish-release`.
2. **Caching:** `gradle/actions/setup-gradle@v4` with `cache-read-only` on PRs; default branch writes cache. Optional `actions/setup-node` with lockfile cache.
3. **Signing:** **No GitHub secrets** for personal sideload — `release` uses `signingConfigs.debug` (still a valid signature; installs on Pixel like any APK). Optional private keystore later if you distribute widely.
4. **Versioning:** `versionName` from `package.json`; `versionCode` = `GITHUB_RUN_NUMBER` offset (monotonic, never reused).
5. **Concurrency:** `concurrency: android-release` on release workflow to avoid duplicate assets.
6. **Verify:** Post-build step checks APK exists and prints `aapt dump badging` version fields (no secret leakage).

References: [Gradle on GitHub Actions](https://docs.gradle.org/current/userguide/github-actions.html), Cap-go [Capacitor CI/CD skill toolchain matrix](https://github.com/Cap-go/capgo-skills/blob/main/skills/capacitor-ci-cd/SKILL.md) (Capacitor 8 = Node 22, JDK 21).

### Last.fm on Android

| Topic | Decision | Rationale |
|-------|----------|-----------|
| API | **Existing web scrobbler** in WebView | Same `track.updateNowPlaying` / `track.scrobble` POST flow |
| Auth | **Token + Browser** (Capacitor `@capacitor/browser`) + app deep link `monochrome://lastfm-callback` | Matches `auth.js` patterns; no password in app unless user chooses mobile session |
| Credentials | User API key/secret optional in settings; default app key as today | Local `localStorage` only |
| Rules | >30s track; scrobble after **min(50% duration, 4 min)**; timestamp = UTC start time | [Official scrobbling guide](https://www.last.fm/api/scrobbling) |
| Offline | **Pending scrobble queue** in IndexedDB (new small module or extend `db.js`); flush batches ≤50 on network + app start | Same semantics as mature Android scrobblers |
| Background | Scrobble on track end / track change; don't rely on WebView timer when service killed — persist state in queue | Foreground playback service already planned (`BackgroundAudio`) |

**Not using:** Simple Last.fm Scrobbler broadcast-only integration as primary path (we are the player, not a secondary app).

### On-device FFmpeg (FLAC → MP3 192k)

| Topic | Decision | Rationale |
|-------|----------|-----------|
| Library | **`dev.ffmpegkit-maintained:ffmpeg-kit-full:8.1.7`** | Drop-in replacement for retired `com.arthenica`; includes **libmp3lame**, SDK 35 + 16KB page size |
| Bridge | **Capacitor plugin** `MonochromeFfmpeg` exposing `transcode(inputPath, outputPath, preset)` | WASM ffmpeg in WebView is heavy and lacks lame in default package |
| Command | `-y -i INPUT -map_metadata 0 -c:a libmp3lame -b:a 192k -ar 44100 OUTPUT.mp3` | User requirement; embed metadata after transcode via taglib if needed |
| Web parity | Add **`FFMPEG_MP3_192`** to `ffmpegFormats.ts` for browser/PWA | Single preset constant shared with Android preset name |

Alternative considered: **FFmpegX-Android** / **AndroidAudioConverter** — rejected (older wrappers, JitPack risk). **ffmpeg-kit-next** — source-only builds, too heavy for CI.

### Local storage layout (Android)

```
Music/Monochrome/{album} - {artist}/   # songs downloaded on purpose (MediaStore, visible to other apps)
{app files}/library/
  audio/{trackKey}.mp3    # tracks cached after a full play
  covers/{hash}.jpg
  index.json          # mirror offline.js shape: version, tracks[], collections{}
  pending_scrobbles.json  # optional; prefer IndexedDB in WebView
```

- **Downloads:** Stream to temp file → optional native transcode → move to `audio/` → update index → embed tags (TagLib via existing TS worker where possible, or ffmpeg `-map_metadata`).
- **Playback:** `WebView` audio src via Capacitor `convertFileSrc` or custom plugin returning content URI.
- **90-day prune:** `WorkManager` periodic task (daily) + trigger on app open: delete entries where `lastPlayedAt < now - 90d` and not in active queue; remove orphan cover files.
- **Play time source:** Extend `listening-tracker.js` to write `lastPlayedAt` per downloaded `trackKey` into native index (sync event from JS).

### Local files (non-app downloads)

- Use **SAF** `ACTION_OPEN_DOCUMENT_TREE` via Capacitor plugin; persist URI permission in `SharedPreferences`.
- Recursive scan of allowed extensions (same set as web: flac, mp3, m4a, wav, ogg).
- Metadata via `readTrackMetadata` (taglib) on a content:// stream opened in plugin.
- Surface in existing **Library → Local** UI (`renderLocalFiles`).

### Account system

- Build flag / `Capacitor.getPlatform() === 'android'` gate: hide login, listening parties, profile sync, PocketBase.
- Keep **Instances / API endpoint** settings for streaming (user-provided HiFi endpoint + dev mode as documented in README).

---

## Phase plan

### Phase 0 — Repo hygiene & Nix dev shell

**Branch:** `feat/android-roadmap` (docs) → merge; implementation branches off `main`.

- [x] Add `shell.nix` (Node 22, JDK 21, Android SDK components, `bun`; `allowUnfree` for Android SDK).
- [ ] Document local build: `nix-shell --run 'bun install && bun run build && npx cap sync android'`.
- [x] Add `docs/ANDROID-ROADMAP.md` (this file) and link from README under a short "Android (experimental)" subsection when Phase 1 completes.

**Parallel-safe:** Yes (docs + nix only).

---

### Phase 1 — Capacitor Android skeleton

- [x] Add `capacitor.config.ts` (`webDir: 'dist'`, app id `st.monochrome.app`, deep link host `lastfm-callback`).
- [x] Run `npx cap add android` (commit `android/` tree; sync assets excluded via `.gitignore`).
- [x] Implement **`BackgroundAudio`** Capacitor plugin (foreground service + notification) referenced in `player.js`.
- [x] Stub **`AndroidDownload`** Capacitor plugin; wire `download-utils.ts`.
- [ ] Wire **Proguard/R8** rules for FFmpegKit if needed.
- [ ] Smoke: debug APK installs, loads bundled `dist`, audio plays (verify on device / CI).

**Depends on:** Phase 0.

---

### Phase 2 — GitHub Actions → Releases APK

- [x] New workflow `.github/workflows/android-release.yml`:
  - Triggers: `workflow_dispatch`, `push: tags: v*`
  - Jobs: `build-web` → `build-android` → `release`
  - Tools: `actions/checkout@v4`, `oven-sh/setup-bun@v2`, `actions/setup-node@v4` (22), `actions/setup-java@v4` (temurin 21), `gradle/actions/setup-gradle@v4`, `android-actions/setup-android@v3`
  - Steps: `bun install`, `bun run build`, `npx cap sync android`, `./gradlew assembleRelease`
  - Upload artifact; `softprops/action-gh-release` or `gh release upload` for tag builds
- [x] **No signing secrets required** — release `buildTypes` use `signingConfigs.debug` for personal sideload.
- [ ] Optional PR workflow: `assembleDebug` on every push (not added yet).

**Depends on:** Phase 1.

**Signing:** Not required for sideload. See [ANDROID-INSTALL.md](ANDROID-INSTALL.md).

---

### Phase 3 — Native download storage + `AndroidDownload` bridge

- [x] Capacitor plugin **`MonochromeLibrary`** (index, chunked writes, delete, export to `Music/`).
- [x] Replace `AndroidDownload.saveDownload` with chunked writes (avoid OOM on large FLAC); the old plugin is gone.
- [x] Use `offline.js` itself on Android through `offline-backend.js`.
- [x] `downloads.js` saves to the shared Music folder.
- [x] Player resolves offline URLs for downloaded tracks.
- [x] Downloads go straight to album folders in the shared Music folder; older ones are moved at startup.

**Depends on:** Phase 1.  
**Parallel with:** Phase 4 (FFmpeg) after plugin scaffold exists.

---

### Phase 4 — On-device transcode (MP3 192k)

- [x] Gradle: `ffmpeg-kit-full:8.1.7` plus `com.arthenica:smart-exception-java`, which it needs but doesn't declare.
- [ ] Plugin **`MonochromeFfmpeg`**: async transcode with progress events to JS.
- [x] Download pipeline: if source is lossless/large → transcode → delete temp FLAC.
- [ ] Add `FFMPEG_MP3_192` in `js/ffmpegFormats.ts`; Android default download quality = 192k MP3.
- [ ] Unit/integration test: transcode fixture FLAC headless (Android instrumented or plugin JVM test with mocked kit if feasible).

**Depends on:** Phase 3.

---

### Phase 5 — Last.fm hardening on mobile

- [ ] Deep link handler for token auth (`App.addListener('appUrlOpen')`).
- [ ] Pending scrobble queue + flush (network regain, startup).
- [ ] Ensure scrobble timestamps use playback start UTC.
- [ ] Settings UI: enable Last.fm, connect, optional custom API key — all local.
- [ ] Disable unrelated scrobblers on Android if desired (ListenBrainz/Maloja optional toggles).

**Depends on:** Phase 1 (can parallel UI with Phase 3).

---

### Phase 6 — 90-day cleanup

- [x] Persist `lastPlayedAt` on index entries when playing library downloads.
- [x] `WorkManager` `PruneLibraryWorker` (auto-cached tracks only) + JS-initiated prune on launch.
- [ ] Settings: retention days default **90**.

**Depends on:** Phase 3.

---

### Phase 7 — SAF local music import

- [x] Plugin **`LocalMusic`**: pick folder, scan, return track list JSON.
- [x] Bridge to `app.js` / `metadata.js` local file flow when `showDirectoryPicker` unavailable.
- [x] Playback via same URI helper as downloads.
- [x] Scan results are kept between starts; rescans only read new and changed files.
- [x] Home, Search, album and artist pages show the music on the device when offline.

**Depends on:** Phase 3.

---

### Phase 8 — Android product polish

- [ ] Gate Monochrome accounts / social features on native Android.
- [ ] Notifications: media style + download progress.
- [ ] App icon / splash from existing Monochrome assets.
- [ ] Update `js/app-downloads.js` / `INSTANCES` copy to point at GitHub Releases for APK.
- [ ] Manual QA checklist (below).

**Depends on:** Phases 2–7.

---

## Parallel execution map (sub-agents)

| Stream A | Stream B | Join point |
|----------|----------|------------|
| Phase 1 + 2 (Capacitor + CI) | Phase 0 `shell.nix` | Before first tagged release |
| Phase 3 Storage plugin | Phase 5 Last.fm deep link | Player offline playback |
| Phase 4 FFmpeg | Phase 6 Prune worker | Stable download library |
| Phase 7 SAF | Phase 8 UI gates | Beta release |

---

## Automated UI test

`. scripts/android-env.sh && bun run android:install && bun run android:e2e` drives the debug APK on an emulator or phone: search, streaming, media notification, caching, download, album folders, airplane-mode Home, search and playback, pruning and local folders. It **clears the app's data and deletes `Music/Monochrome` and `Music/Loose`** on that device. The service is replaced by fixtures, so the Turnstile check and real streams still need a person.

## Manual QA checklist (pre-release)

1. Install APK from Releases; cold start; stream track over cellular/Wi‑Fi.
2. Download album; verify MP3 192k on disk; cover embedded or sidecar in index.
3. Airplane mode; play downloaded track; seek; background playback with notification.
4. Last.fm: connect account; verify now playing; play >50% — scrobble appears on last.fm profile.
5. Kill app mid-play; relaunch; pending scrobble eventually posts.
6. Import SAF folder; play external MP3/FLAC.
7. Set clock forward 91 days or lower retention in debug; prune removes stale files.
8. Upgrade install over previous APK; index migration intact.

---

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| API domain allowlist blocks fork streaming | Document required instance/dev endpoint; default to user-configured HiFi API in settings |
| FFmpegKit APK size (~30–50MB) | Accept for v1; later optional `ffmpeg-kit-audio` flavor |
| WebView background throttling | Foreground `BackgroundAudio` service + media session |
| Large FLAC download memory | Stream to disk; transcode from file path, not base64 |
| No signing secrets | Debug APK on Releases until user adds secrets |

---

## Progress log

| Date | Phase | Notes |
|------|-------|-------|
| 2026-12-25 | 3, 4, 6, 7 | Synced with upstream; `offline.js` runs on Android; fixed FFmpeg crash on every lossless download; UI test suite |
| 2025-12-18 | 1–2 | Capacitor android tree, BackgroundAudio + AndroidDownload plugins, debug-signed release CI |
| 2025-12-18 | 0 | Roadmap + `shell.nix` + `shell-web.nix` (Node 22, Bun, JDK 21, Android SDK) |
| 2025-12-18 | — | Roadmap created from codebase audit + Last.fm / Capacitor CI / FFmpegKit research |

_Update this table at the end of each implementation session._

---

## Implementation order (next actions)

1. Phase 0: `shell.nix` + commit this roadmap.
2. Phase 1: `capacitor.config.ts`, generate `android/`, `BackgroundAudio` plugin.
3. Phase 2: `android-release.yml` producing APK artifact.
4. Continue Phases 3–8 per table above.

When all acceptance rows G1–G9 are checked, mark roadmap **Status: Complete** and open PR to `main`.