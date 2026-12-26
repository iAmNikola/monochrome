import { buildTrackFilename, formatPathTemplate, getExtensionFromBlob } from './utils.js';
import { isShared, offlineBackend as backend } from './offline-backend.js';
import { modernSettings } from './ModernSettings.js';

export const offlineSupported = !!backend;

const MP3_KBPS = 192;
const CONCURRENCY = 2;
const entries = new Map();
const collections = new Map();
const pending = new Map();
const queue = [];
let active = 0;
let opened = false;
let ready = null;
let writing = Promise.resolve();
const coverFiles = new Map();

const keyOf = (t) => String(t && typeof t === 'object' ? t.id : t);

function emit() {
    window.dispatchEvent(new CustomEvent('offline-changed'));
}

function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
}

function fileBase(key) {
    return `${key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}-${hash(key)}`;
}

function slim(track) {
    try {
        return JSON.parse(JSON.stringify(track));
    } catch {
        return {
            id: track.id,
            title: track.title,
            duration: track.duration,
            artist: track.artist,
            artists: track.artists,
            album: track.album,
        };
    }
}

function persist() {
    const tracks = [...entries.values()];
    writing = writing
        .then(() => backend.writeIndex({ version: 1, tracks, collections: Object.fromEntries(collections) }))
        .catch((e) => console.warn('[offline] index write failed', e));
    return writing;
}

const coverFileOf = (cover) => backend.coverName(`cover-${hash(String(cover))}.img`);

function indexCovers() {
    coverFiles.clear();
    for (const e of entries.values()) if (e.cover && e.coverFile) coverFiles.set(e.cover, e.coverFile);
}

export function offlineCoverUrl(cover) {
    if (!opened || !cover) return null;
    const file = coverFiles.get(cover);
    return file ? backend.url(file) : null;
}

async function saveCover(track, api) {
    const cover = track?.album?.cover;
    if (!cover || typeof cover !== 'string') return {};
    const coverFile = coverFileOf(cover);
    if (coverFiles.get(cover) === coverFile) return { cover, coverFile };
    try {
        const url = api.getRemoteCoverUrl?.(cover, '640') || cover;
        if (!/^https?:/i.test(url)) return {};
        const res = await fetch(url);
        if (!res.ok) return {};
        const image = await res.blob();
        if (!image.size) return {};
        await backend.save(coverFile, image);
        coverFiles.set(cover, coverFile);
        return { cover, coverFile };
    } catch {
        return {};
    }
}

async function pruneCovers() {
    const used = new Set([...entries.values()].map((e) => e.coverFile).filter(Boolean));
    const stale = [...new Set(coverFiles.values())].filter((f) => !used.has(f));
    indexCovers();
    if (stale.length) await backend.remove(stale).catch(() => {});
}

export function initOffline() {
    if (!offlineSupported) return Promise.resolve();
    ready ??= (async () => {
        const { index, files } = await backend.open();
        const sizes = new Map(files.map(([name, size]) => [name, size]));
        let dirty = false;
        for (const e of Array.isArray(index?.tracks) ? index.tracks : []) {
            if (e?.key && e.track && sizes.has(e.file)) entries.set(e.key, { ...e, size: sizes.get(e.file) });
            else dirty = true;
        }
        for (const [k, keys] of Object.entries(index?.collections || {})) {
            if (Array.isArray(keys)) collections.set(k, keys.map(String));
        }
        for (const e of entries.values()) if (e.coverFile && !sizes.has(e.coverFile)) delete e.coverFile;
        indexCovers();
        const known = new Set([...entries.values()].flatMap((e) => [e.file, e.coverFile].filter(Boolean)));
        // Never the shared ones: a song in the Music folder is the user's, even if we lost track of it.
        const orphans = [...sizes.keys()].filter((n) => !known.has(n) && !isShared(n));
        if (orphans.length) await backend.remove(orphans).catch(() => {});
        opened = true;
        if (dirty) await persist();
        emit();
        // Downloads from before they went to the Music folder.
        void shareDownloads([...entries.values()]);
    })().catch((e) => console.warn('[offline] init failed', e));
    return ready;
}

/** Waits for the download index, but never holds up playback for long if storage misbehaves. */
export function offlineReady() {
    if (!offlineSupported || opened) return Promise.resolve();
    return Promise.race([initOffline(), new Promise((resolve) => setTimeout(resolve, 3000))]);
}

export const isOffline = (track) => entries.has(keyOf(track));
export const isOfflinePending = (track) => pending.has(keyOf(track));
export const offlineCount = () => entries.size;
export const collectionKey = (type, item) => `${type}:${item?.uuid || item?.id}`;

export function isCollectionOffline(key) {
    const keys = collections.get(key);
    return !!keys?.length && keys.every((k) => entries.has(k));
}

export function offlineTracks() {
    return [...entries.values()].sort((a, b) => b.addedAt - a.addedAt).map((e) => e.track);
}

/** Where a download is in the phone's shared storage, e.g. "Music/Monochrome/Album/Song.mp3". */
export const offlinePath = (track) => entries.get(keyOf(track))?.path || null;

export function offlineUsage() {
    let bytes = 0;
    for (const e of entries.values()) bytes += e.size || 0;
    return bytes;
}

export function offlineStreamInfo(id) {
    const e = id == null ? null : entries.get(String(id));
    if (!e || !opened) return null;
    return {
        url: backend.url(e.file),
        provider: 'offline',
        source: 'offline',
        quality: e.quality,
        codec: e.ext === 'flac' ? 'flac' : e.ext,
        lossless: e.ext === 'flac' || e.ext === 'wav',
        rgInfo: e.rgInfo || null,
    };
}

export function canSaveOffline(track) {
    return (
        !!track &&
        track.type !== 'video' &&
        !track.isLocal &&
        !track.isTracker &&
        !track.isPodcast &&
        !track.isUnavailable
    );
}

async function download({ track, api, quality, auto }) {
    // Auto-caching happens behind the user's back, so it shouldn't pop up the download panel.
    if (auto) return store(track, api, quality, { auto });
    const ui = await import('./downloads.js').catch(() => null);
    const taskId = `offline:${keyOf(track)}`;
    const abort = new AbortController();
    ui?.addDownloadTask(taskId, track, null, api, abort);
    try {
        await store(track, api, quality, {
            onProgress: (p) => ui?.updateDownloadProgress(taskId, p),
            signal: abort.signal,
        });
        ui?.completeDownloadTask(taskId, true);
        setTimeout(() => ui?.removeDownloadTask?.(taskId), 2500);
    } catch (e) {
        if (e?.name === 'AbortError') throw e;
        ui?.completeDownloadTask(taskId, false, 'Offline download failed');
        throw e;
    }
}

/** Lossless downloads are converted on the phone unless the user turned that off. */
export function convertsLosslessDownloads() {
    return !!backend?.saveAsMp3 && localStorage.getItem('offline-convert-lossless') !== 'false';
}

async function saveAudio(key, blob, ext, onProgress) {
    if (convertsLosslessDownloads() && (ext === 'flac' || ext === 'wav')) {
        const file = backend.audioName(`${fileBase(key)}.mp3`);
        onProgress?.({ stage: 'processing', message: `Converting to MP3 ${MP3_KBPS}k...` });
        try {
            return { file, ext: 'mp3', size: await backend.saveAsMp3(file, blob, ext, MP3_KBPS) };
        } catch (e) {
            console.warn('[offline] conversion failed, keeping the original file', e);
        }
    }
    const file = backend.audioName(`${fileBase(key)}.${ext}`);
    return { file, ext, size: await backend.save(file, blob) };
}

const MIME_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', wav: 'audio/x-wav', ogg: 'audio/ogg' };

/** Album folder and file name, following the same templates as desktop downloads. */
function sharedName({ track, quality, ext }) {
    const date = new Date(track.album?.releaseDate || track.streamStartDate || NaN);
    return {
        folder: formatPathTemplate(modernSettings.folderTemplate, {
            albumTitle: track.album?.title,
            albumArtist: track.album?.artist?.name || track.artist?.name || track.artists?.[0]?.name,
            year: isNaN(date.getTime()) ? '' : date.getFullYear(),
        }),
        filename: buildTrackFilename(track, quality, ext).split('/').pop(),
        mime: MIME_TYPES[ext] || 'audio/mpeg',
    };
}

const isLoaded = (file) => [...document.querySelectorAll('audio')].some((el) => el.src.includes(file.split('/').pop()));

/**
 * Moves deliberate downloads to the phone's Music folder, where other players see them. Auto-cached
 * tracks stay private because they come and go. A song that can't be moved still plays from here.
 */
async function shareDownloads(candidates) {
    if (!backend.canShare) return;
    await modernSettings.waitPending();
    for (const e of candidates) {
        if (e.auto !== false || isShared(e.file) || entries.get(e.key) !== e) continue;
        const old = e.file;
        try {
            const { uri, path, size } = await backend.share(old, sharedName(e));
            if (entries.get(e.key) !== e || e.file !== old) {
                await backend.remove([uri]); // Removed or moved in the meantime.
                continue;
            }
            Object.assign(e, { file: uri, path, size });
            await persist();
            emit();
            // Deleting a file that is playing would cut it off; the next start cleans it up instead.
            if (!isLoaded(old)) await backend.remove([old]);
        } catch (err) {
            console.warn('[offline] could not move a download to the Music folder', err);
        }
    }
}

async function store(track, api, quality, { onProgress, signal, auto = false } = {}) {
    const key = keyOf(track);
    const blob = await api.downloadTrack(track.id, quality, undefined, {
        track,
        triggerDownload: false,
        onProgress,
        signal,
    });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!(blob instanceof Blob) || !blob.size) throw new Error('Download returned no audio');
    const sourceExt = ((await getExtensionFromBlob(blob)) || 'flac').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'flac';
    const { file, ext, size } = await saveAudio(key, blob, sourceExt, onProgress);
    onProgress?.({ stage: 'processing', message: 'Saving cover...' });
    const art = await saveCover(track, api);
    const old = entries.get(key);
    const now = Date.now();
    const servedQuality = ext === 'mp3' && sourceExt !== 'mp3' ? 'HIGH' : quality;
    entries.set(key, {
        key,
        file,
        size,
        ext,
        quality: servedQuality,
        addedAt: now,
        lastPlayedAt: now,
        auto,
        track: slim(track),
        ...art,
    });
    if (old && old.file !== file) await backend.remove([old.file]).catch(() => {});
    await persist();
    await shareDownloads([entries.get(key)]);
}

function pump() {
    while (active < CONCURRENCY && queue.length) {
        const job = queue.shift();
        active++;
        void download(job)
            .then(job.resolve, job.reject)
            .finally(() => {
                active--;
                pending.delete(keyOf(job.track));
                emit();
                pump();
            });
    }
}

export async function saveOffline(tracks, { api, quality, collection, auto = false }) {
    if (!offlineSupported) return { saved: 0, failed: 0, skipped: tracks.length };
    await initOffline();
    if (!auto) await keepDownloads(tracks);
    const todo = [];
    const seen = new Set();
    for (const t of tracks) {
        const key = keyOf(t);
        if (!canSaveOffline(t) || seen.has(key) || entries.has(key)) continue;
        seen.add(key);
        if (pending.has(key)) {
            todo.push(pending.get(key));
            continue;
        }
        const p = new Promise((resolve, reject) => queue.push({ track: t, api, quality, auto, resolve, reject }));
        pending.set(key, p);
        todo.push(p);
    }
    emit();
    pump();
    const results = await Promise.allSettled(todo);
    // One of these may have been an auto-cache job already in flight when the user asked for it.
    if (!auto) await keepDownloads(tracks);
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length)
        console.warn(
            '[offline] downloads failed',
            failed.map((r) => r.reason)
        );
    if (collection) {
        const keys = [...new Set(tracks.filter(canSaveOffline).map(keyOf))].filter((k) => entries.has(k));
        if (keys.length) collections.set(collection, keys);
        await persist();
        emit();
    }
    return { saved: results.length - failed.length, failed: failed.length, skipped: tracks.length - todo.length };
}

/** An auto-cached track the user then downloads on purpose must survive pruning. */
async function keepDownloads(tracks) {
    let changed = false;
    for (const t of tracks) {
        const e = entries.get(keyOf(t));
        if (!e || e.auto === false) continue;
        e.auto = false;
        changed = true;
    }
    for (const job of queue) if (tracks.some((t) => keyOf(t) === keyOf(job.track))) job.auto = false;
    if (!changed) return;
    await persist();
    await shareDownloads(tracks.map((t) => entries.get(keyOf(t))).filter(Boolean));
}

/** Records a play, which is what keeps an auto-cached track from being pruned. */
export async function touchOffline(track) {
    const e = entries.get(keyOf(track));
    if (!e) return;
    e.lastPlayedAt = Date.now();
    await persist();
}

/** Drops auto-cached tracks that weren't played for `days`; deliberate downloads stay. */
export async function pruneOffline(days) {
    if (!offlineSupported) return 0;
    await initOffline();
    await backend.setRetentionDays?.(days)?.catch(() => {});
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const stale = [...entries.values()].filter((e) => e.auto !== false && (e.lastPlayedAt || e.addedAt || 0) < cutoff);
    return removeOffline(stale.map((e) => ({ id: e.key })));
}

export async function removeOfflineCollection(key) {
    const keys = collections.get(key) || [];
    collections.delete(key);
    const n = await removeOffline(keys.map((id) => ({ id })));
    if (!n) await persist();
    return n;
}

export async function removeOffline(tracks) {
    if (!offlineSupported) return 0;
    await initOffline();
    const names = [];
    for (const t of tracks) {
        const e = entries.get(keyOf(t));
        if (!e) continue;
        entries.delete(e.key);
        names.push(e.file);
    }
    for (const [k, keys] of collections) if (!keys.some((key) => entries.has(key))) collections.delete(k);
    if (!names.length) return 0;
    emit();
    await persist();
    await backend.remove(names).catch((e) => console.warn('[offline] delete failed', e));
    await pruneCovers();
    return names.length;
}

export async function clearOffline() {
    if (!offlineSupported) return;
    await initOffline();
    entries.clear();
    collections.clear();
    coverFiles.clear();
    for (const job of queue.splice(0)) {
        pending.delete(keyOf(job.track));
        job.reject(new Error('Offline downloads cleared'));
    }
    await writing;
    await backend.clear();
    emit();
}

export function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
