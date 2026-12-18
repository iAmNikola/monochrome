/**
 * Android app-private stream library: auto-save after a full play, replay from disk,
 * prune tracks unused for 90 days (see PruneLibraryWorker).
 */
import { Capacitor } from '@capacitor/core';
import { isAndroidNative } from './native-shell';
import { canSaveOffline } from './offline.js';
import { getExtensionFromBlob } from './utils.js';
import { transcodeFileToMp3 } from './android-transcode';

const RETENTION_DAYS_DEFAULT = 90;
const CONCURRENCY = 1;

type LibraryPlugin = {
    readIndex: () => Promise<{ json?: string }>;
    writeIndex: (opts: { json: string }) => Promise<void>;
    writeFileBase64: (opts: { path: string; data: string }) => Promise<{ absolutePath?: string; size?: number }>;
    deleteRelativePaths: (opts: { paths: string[] }) => Promise<void>;
    getAbsolutePath: (opts: { path: string }) => Promise<{ absolutePath?: string; exists?: boolean; size?: number }>;
    setRetentionDays: (opts: { days: number }) => Promise<void>;
};

export type AndroidLibraryEntry = {
    key: string;
    file: string;
    ext: string;
    quality: string;
    addedAt: number;
    lastPlayedAt: number;
    size: number;
    track: Record<string, unknown>;
    cover?: string;
    coverFile?: string;
};

const entries = new Map<string, AndroidLibraryEntry>();
const absPaths = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
const queue: Array<{
    track: { id: string };
    api: { downloadTrack: Function; getRemoteCoverUrl?: Function };
    quality: string;
    resolve: () => void;
    reject: (e: unknown) => void;
}> = [];
let active = 0;
let ready: Promise<void> | null = null;
let libraryLoaded = false;
let writing = Promise.resolve();
const coverFiles = new Map<string, string>();

let plugin: LibraryPlugin | null | undefined;

const NATIVE_CALL_TIMEOUT_MS = 12_000;

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out`)), NATIVE_CALL_TIMEOUT_MS);
        promise.then(
            (v) => {
                clearTimeout(timer);
                resolve(v);
            },
            (e) => {
                clearTimeout(timer);
                reject(e);
            }
        );
    });
}

function keyOf(t: unknown): string {
    return String(t && typeof t === 'object' && t !== null && 'id' in t ? (t as { id: string }).id : t);
}

function hash(s: string): string {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
}

function fileBase(key: string): string {
    return `${key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}-${hash(key)}`;
}

function slim(track: Record<string, unknown>): Record<string, unknown> {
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

function emit(): void {
    window.dispatchEvent(new CustomEvent('android-library-changed'));
}

async function getPlugin(): Promise<LibraryPlugin | null> {
    if (plugin !== undefined) return plugin;
    if (!isAndroidNative()) {
        plugin = null;
        return null;
    }
    try {
        const { registerPlugin } = await import('@capacitor/core');
        plugin = registerPlugin<LibraryPlugin>('MonochromeLibrary');
        return plugin;
    } catch {
        plugin = null;
        return null;
    }
}

function toPlayableUrl(absolutePath: string): string {
    return Capacitor.convertFileSrc(absolutePath);
}

function persistIndex(): Promise<void> {
    writing = writing
        .then(async () => {
            const lib = await getPlugin();
            if (!lib) return;
            const payload = JSON.stringify({ version: 1, tracks: [...entries.values()] });
            await lib.writeIndex({ json: payload });
        })
        .catch((e) => console.warn('[android-library] index write failed', e));
    return writing;
}

const coverFileOf = (cover: string) => `covers/cover-${hash(String(cover))}.img`;

function indexCovers(): void {
    coverFiles.clear();
    for (const e of entries.values()) {
        if (e.cover && e.coverFile) coverFiles.set(e.cover, e.coverFile);
    }
}

export function androidLibrarySupported(): boolean {
    return isAndroidNative();
}

export function androidAutoCacheEnabled(): boolean {
    if (!isAndroidNative()) return false;
    const v = localStorage.getItem('android-auto-cache');
    return v !== '0' && v !== 'false';
}

export function androidLibraryRetentionDays(): number {
    const raw = parseInt(localStorage.getItem('android-library-retention-days') || '', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : RETENTION_DAYS_DEFAULT;
}

export function isAndroidLibraryCached(track: unknown): boolean {
    return entries.has(keyOf(track));
}

export function isAndroidLibraryPending(track: unknown): boolean {
    return pending.has(keyOf(track));
}

export function androidLibraryCount(): number {
    return entries.size;
}

export function androidLibraryUsageBytes(): number {
    let b = 0;
    for (const e of entries.values()) b += e.size || 0;
    return b;
}

export function androidLibraryStreamInfo(id: string | null | undefined): {
    url: string;
    provider: string;
    source: string;
    playbackType: string;
    quality: string;
    codec: string;
    lossless: boolean;
    mimeType: string;
    rgInfo: null;
} | null {
    const e = id == null ? null : entries.get(String(id));
    if (!e) return null;
    const abs = absPaths.get(e.file);
    if (!abs) return null;
    const ext = e.ext || 'mp3';
    const mimeType =
        ext === 'mp3' ? 'audio/mpeg' : ext === 'flac' ? 'audio/flac' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg';
    return {
        url: toPlayableUrl(abs),
        provider: 'android-library',
        source: 'android-library',
        playbackType: 'direct',
        quality: e.quality,
        codec: ext,
        lossless: ext === 'flac' || ext === 'wav',
        mimeType,
        rgInfo: null,
    };
}

export function androidLibraryCoverUrl(cover: string | null | undefined): string | null {
    if (!cover) return null;
    const file = coverFiles.get(cover);
    if (!file) return null;
    const abs = absPaths.get(file);
    if (!abs) return null;
    return toPlayableUrl(abs);
}

/** Hot path: only returns a hit when the native index has finished loading. */
export function peekAndroidLibraryStreamInfo(id: string | null | undefined) {
    if (!libraryLoaded) return null;
    return androidLibraryStreamInfo(id);
}

export function peekAndroidLibraryCoverUrl(cover: string | null | undefined): string | null {
    if (!libraryLoaded) return null;
    return androidLibraryCoverUrl(cover);
}

export async function initAndroidLibrary(): Promise<void> {
    if (!isAndroidNative()) return;
    if (ready) return ready;
    ready = (async () => {
        libraryLoaded = false;
        const lib = await getPlugin();
        if (!lib) return;
        const { json } = await withTimeout(lib.readIndex(), 'MonochromeLibrary.readIndex');
        let index: { tracks?: AndroidLibraryEntry[] } = {};
        try {
            index = JSON.parse(json || '{"version":1,"tracks":[]}');
        } catch {
            index = { tracks: [] };
        }
        entries.clear();
        absPaths.clear();
        let dirty = false;
        for (const e of Array.isArray(index.tracks) ? index.tracks : []) {
            if (!e?.key || !e.file || !e.track) {
                dirty = true;
                continue;
            }
            const stat = await withTimeout(lib.getAbsolutePath({ path: e.file }), 'getAbsolutePath');
            if (!stat.exists || (stat.size ?? 0) < 512) {
                dirty = true;
                continue;
            }
            const size = stat.size ?? e.size ?? 0;
            absPaths.set(e.file, stat.absolutePath || '');
            if (e.coverFile) {
                const cst = await withTimeout(lib.getAbsolutePath({ path: e.coverFile }), 'getAbsolutePath');
                if (cst.exists && cst.absolutePath) absPaths.set(e.coverFile, cst.absolutePath);
                else delete e.coverFile;
            }
            entries.set(e.key, { ...e, size, lastPlayedAt: e.lastPlayedAt || e.addedAt || Date.now() });
        }
        indexCovers();
        if (dirty) await persistIndex();
        try {
            await lib.setRetentionDays({ days: androidLibraryRetentionDays() });
        } catch {
            /* optional on older builds */
        }
        libraryLoaded = true;
        if (dirty) emit();
    })()
        .catch((e) => {
            libraryLoaded = false;
            ready = null;
            console.warn('[android-library] init failed', e);
        });
    return ready;
}

/** Fire-and-forget init; safe before the Capacitor bridge is fully up. */
export function ensureAndroidLibraryInit(): void {
    if (!isAndroidNative()) return;
    void initAndroidLibrary();
}

export async function touchAndroidLibraryPlay(trackId: string): Promise<void> {
    if (!isAndroidNative()) return;
    await initAndroidLibrary();
    const key = String(trackId);
    const e = entries.get(key);
    if (!e) return;
    e.lastPlayedAt = Date.now();
    await persistIndex();
}

async function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => {
            const s = (r.result as string) || '';
            const c = s.indexOf(',');
            resolve(c >= 0 ? s.substring(c + 1) : s);
        };
        r.onerror = () => reject(new Error('base64 read failed'));
        r.readAsDataURL(blob);
    });
}

async function saveCover(
    track: Record<string, unknown>,
    api: { getRemoteCoverUrl?: (id: string, size: string) => string }
): Promise<{ cover?: string; coverFile?: string }> {
    const album = track?.album as { cover?: string } | undefined;
    const cover = album?.cover;
    if (!cover || typeof cover !== 'string') return {};
    const coverFile = coverFileOf(cover);
    if (coverFiles.get(cover) === coverFile && absPaths.has(coverFile)) {
        return { cover, coverFile };
    }
    try {
        const url = api.getRemoteCoverUrl?.(cover, '640') || cover;
        if (!/^https?:/i.test(url)) return {};
        const res = await fetch(url);
        if (!res.ok) return {};
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!bytes.length) return {};
        const lib = await getPlugin();
        if (!lib) return {};
        const b64 = await blobToBase64(new Blob([bytes]));
        const wrote = await lib.writeFileBase64({ path: coverFile, data: b64 });
        if (wrote.absolutePath) absPaths.set(coverFile, wrote.absolutePath);
        coverFiles.set(cover, coverFile);
        return { cover, coverFile };
    } catch {
        return {};
    }
}

async function storeCachedTrack(
    track: Record<string, unknown> & { id: string },
    api: { downloadTrack: Function; getRemoteCoverUrl?: Function },
    quality: string
): Promise<void> {
    const lib = await getPlugin();
    if (!lib) throw new Error('Library plugin unavailable');
    const key = keyOf(track);
    const blob = await api.downloadTrack(track.id, quality, undefined, {
        track,
        triggerDownload: false,
    });
    if (!(blob instanceof Blob) || !blob.size) throw new Error('Download returned no audio');

    let ext = ((await getExtensionFromBlob(blob)) || 'mp3').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    const tempRel = `audio/temp-${fileBase(key)}.${ext}`;
    const b64 = await blobToBase64(blob);
    const tempWrite = await lib.writeFileBase64({ path: tempRel, data: b64 });
    const tempAbs = tempWrite.absolutePath;
    if (!tempAbs) throw new Error('Temp write failed');

    let finalRel = `audio/${fileBase(key)}.${ext}`;
    let finalExt = ext;

    if (ext !== 'mp3') {
        finalRel = `audio/${fileBase(key)}.mp3`;
        finalExt = 'mp3';
        const outStat = await lib.getAbsolutePath({ path: finalRel });
        const outAbs = outStat.absolutePath || '';
        await transcodeFileToMp3(tempAbs, outAbs, 192);
        await lib.deleteRelativePaths({ paths: [tempRel] });
    } else if (tempRel !== finalRel) {
        await lib.writeFileBase64({ path: finalRel, data: b64 });
        await lib.deleteRelativePaths({ paths: [tempRel] });
    }

    const stat = await lib.getAbsolutePath({ path: finalRel });
    if (!stat.exists || !stat.absolutePath) throw new Error('Cached file missing after write');
    absPaths.set(finalRel, stat.absolutePath);
    const art = await saveCover(track, api);
    const now = Date.now();
    const old = entries.get(key);
    entries.set(key, {
        key,
        file: finalRel,
        ext: finalExt,
        quality,
        addedAt: old?.addedAt || now,
        lastPlayedAt: now,
        size: stat.size || tempWrite.size || blob.size,
        track: slim(track),
        ...art,
    });
    if (old && old.file !== finalRel) {
        await lib.deleteRelativePaths({ paths: [old.file].filter(Boolean) });
        absPaths.delete(old.file);
    }
    await persistIndex();
    libraryLoaded = true;
}

function pump(): void {
    void (async () => {
        while (active < CONCURRENCY && queue.length) {
            const job = queue.shift();
            if (!job) break;
            active++;
            const k = keyOf(job.track);
            try {
                await storeCachedTrack(
                    job.track as Record<string, unknown> & { id: string },
                    job.api as { downloadTrack: Function; getRemoteCoverUrl?: Function },
                    job.quality
                );
                job.resolve();
            } catch (e) {
                job.reject(e);
            } finally {
                active--;
                pending.delete(k);
                emit();
            }
        }
    })();
}

function enqueueCache(
    track: { id: string },
    api: { downloadTrack: Function; getRemoteCoverUrl?: Function },
    quality: string
): Promise<void> {
    const key = keyOf(track);
    if (entries.has(key)) return Promise.resolve();
    const existing = pending.get(key);
    if (existing) return existing;
    const p = new Promise<void>((resolve, reject) => {
        queue.push({ track, api, quality, resolve, reject });
    });
    pending.set(key, p);
    pump();
    return p;
}

/** After a track ends (full play), save to the app library if enabled. Skips if already on disk. */
export async function autoCacheAfterFullPlay(
    track: Record<string, unknown> | null | undefined,
    api: { downloadTrack: Function; getRemoteCoverUrl?: Function }
): Promise<void> {
    if (!track || !androidAutoCacheEnabled() || !canSaveOffline(track)) return;
    if (isAndroidLibraryCached(track)) return;
    await initAndroidLibrary();
    const quality = localStorage.getItem('playback-quality') || 'HIGH';
    try {
        await enqueueCache(track as { id: string }, api, quality);
    } catch (e) {
        console.warn('[android-library] auto-cache failed', e);
    }
}

export async function pruneAndroidLibrary(): Promise<number> {
    if (!isAndroidNative()) return 0;
    await initAndroidLibrary();
    const lib = await getPlugin();
    if (!lib) return 0;
    const days = androidLibraryRetentionDays();
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const removed: string[] = [];
    const paths: string[] = [];
    for (const [key, e] of entries) {
        const last = e.lastPlayedAt || e.addedAt || 0;
        if (last >= cutoff) continue;
        entries.delete(key);
        removed.push(key);
        paths.push(e.file);
        if (e.coverFile) paths.push(e.coverFile);
        absPaths.delete(e.file);
        if (e.coverFile) absPaths.delete(e.coverFile);
    }
    if (!removed.length) return 0;
    await lib.deleteRelativePaths({ paths });
    await persistIndex();
    indexCovers();
    emit();
    return removed.length;
}