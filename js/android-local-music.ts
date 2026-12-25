import { Capacitor, registerPlugin } from '@capacitor/core';
import { isAndroidNative } from './native-shell';

type LocalMusicPlugin = {
    pickFolder: () => Promise<{ uri?: string }>;
    scanFolder: () => Promise<{ tracks?: ScannedTrack[]; uri?: string }>;
    hasFolder: () => Promise<{ selected: boolean; uri?: string }>;
};

type ScannedTrack = {
    id: string;
    title: string;
    artist: string;
    album: string;
    duration: number;
    contentUri: string;
    coverPath?: string;
};

/** Same shape readTrackMetadata() produces on the web, minus the File object. */
function toTrack(t: ScannedTrack) {
    const artist = { name: t.artist };
    return {
        id: t.id,
        title: t.title,
        artist,
        artists: [artist],
        album: {
            title: t.album,
            artist,
            cover: t.coverPath ? Capacitor.convertFileSrc(t.coverPath) : 'assets/appicon.png',
        },
        duration: t.duration,
        isLocal: true,
        // The WebView can't open content:// directly; Capacitor serves it from the app's own origin.
        audioUrl: Capacitor.convertFileSrc(t.contentUri),
    };
}

export type AndroidLocalTrack = ReturnType<typeof toTrack>;

// Never return a plugin from an async function: awaiting the proxy calls a native "then()" and throws.
const localMusic = registerPlugin<LocalMusicPlugin>('LocalMusic');

export async function pickAndroidMusicFolder(): Promise<string | null> {
    if (!isAndroidNative()) return null;
    return (await localMusic.pickFolder()).uri ?? null;
}

export async function scanAndroidMusicFolder(): Promise<AndroidLocalTrack[]> {
    if (!isAndroidNative()) return [];
    return ((await localMusic.scanFolder()).tracks ?? []).map(toTrack);
}

export async function androidMusicFolderSelected(): Promise<boolean> {
    return isAndroidNative() && (await localMusic.hasFolder()).selected;
}
