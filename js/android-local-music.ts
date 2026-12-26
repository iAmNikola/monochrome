import { Capacitor, registerPlugin } from '@capacitor/core';
import { deviceAlbumId, deviceArtistId } from './device-library.js';
import { isAndroidNative } from './native-shell';

type LocalMusicPlugin = {
    pickFolder: () => Promise<{ uri?: string }>;
    cachedTracks: () => Promise<{ tracks: ScannedTrack[] }>;
    scanFolder: () => Promise<{ tracks: ScannedTrack[]; changed: boolean; uri: string }>;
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
    albumArtist?: string;
    year?: string;
    trackNumber: number;
    discNumber: number;
    path: string;
};

/** Same shape readTrackMetadata() produces on the web, minus the File object. */
function toTrack(t: ScannedTrack) {
    const artist = { id: deviceArtistId(t.artist), name: t.artist };
    const albumArtist = t.albumArtist ? { id: deviceArtistId(t.albumArtist), name: t.albumArtist } : artist;
    return {
        id: t.id,
        title: t.title,
        artist,
        artists: [artist],
        album: {
            id: deviceAlbumId(t.album, albumArtist.name),
            title: t.album,
            artist: albumArtist,
            releaseDate: /^\d{4}/.exec(t.year ?? '')?.[0],
            cover: t.coverPath ? Capacitor.convertFileSrc(t.coverPath) : 'assets/appicon.png',
        },
        trackNumber: t.trackNumber,
        discNumber: t.discNumber,
        duration: t.duration,
        path: t.path,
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

const toSortedTracks = (tracks: ScannedTrack[]) =>
    tracks.map(toTrack).sort((a, b) => a.artist.name.localeCompare(b.artist.name));

/** The previous scan's tracks, without touching the folder. */
export async function cachedAndroidMusic(): Promise<AndroidLocalTrack[]> {
    return toSortedTracks((await localMusic.cachedTracks()).tracks);
}

/** Looks for new, changed and removed files. Resolves to null when there are none. */
export async function scanAndroidMusicFolder(): Promise<AndroidLocalTrack[] | null> {
    const { tracks, changed } = await localMusic.scanFolder();
    return changed ? toSortedTracks(tracks) : null;
}

export async function androidMusicFolderSelected(): Promise<boolean> {
    return isAndroidNative() && (await localMusic.hasFolder()).selected;
}
