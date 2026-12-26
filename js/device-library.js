// Everything playable without a connection: downloads and cached tracks (offline.js) plus the local
// music folder, grouped into albums and artists in the shape the catalog uses.
import { isOffline, offlinePath, offlineTracks } from './offline.js';

const ID_PREFIX = 'device-';

/** Lower case, without accents, punctuation or repeated spaces. */
const normalize = (s) =>
    String(s ?? '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

function deviceId(...names) {
    const key = names.map(normalize).join('|');
    // 53-bit hash (cyrb53): ids end up in URLs and must be the same after a restart.
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < key.length; i++) {
        const c = key.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ID_PREFIX + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const isDeviceId = (id) => String(id ?? '').startsWith(ID_PREFIX);
export const deviceArtistId = (name) => deviceId('artist', name);
export const deviceAlbumId = (title, artist) => deviceId('album', title, artist);

const isKnown = (name) => !!name && !/^unknown (artist|album)$/i.test(name);
const artistsOf = (t) => (t.artists?.length ? t.artists : t.artist ? [t.artist] : []).filter((a) => isKnown(a?.name));

let localTracks = [];
let index = null;

/** Tracks from the local music folder. */
export function setLocalTracks(tracks) {
    localTracks = tracks;
    index = null;
    window.dispatchEvent(new CustomEvent('device-library-changed'));
}

if (typeof window !== 'undefined') {
    window.addEventListener('offline-changed', () => {
        index = null;
        window.dispatchEvent(new CustomEvent('device-library-changed'));
    });
}

function build() {
    const downloads = offlineTracks();
    // Downloads live in the shared Music folder too, so a scan of it finds them a second time.
    const downloadPaths = new Set(downloads.map(offlinePath).filter(Boolean));
    const tracks = [...downloads, ...localTracks.filter((t) => !downloadPaths.has(t.path))];

    const albums = new Map();
    const artists = new Map();
    const byId = { album: new Map(), artist: new Map() };
    for (const track of tracks) {
        const credited = artistsOf(track);
        for (const { id, name, picture } of credited) {
            const key = normalize(name) || name;
            let artist = artists.get(key);
            if (!artist) artists.set(key, (artist = { id: null, name, picture: null, tracks: [], albums: [] }));
            // The catalog's id wins, so the same link works on- and offline.
            if (id && (!artist.id || isDeviceId(artist.id))) artist.id = String(id);
            artist.picture ||= track.album?.cover || picture || null;
            if (!artist.tracks.includes(track)) artist.tracks.push(track);
            for (const alias of [id, deviceArtistId(name)]) if (alias) byId.artist.set(String(alias), artist);
        }

        const { id, title, cover, releaseDate } = track.album || {};
        if (!isKnown(title)) continue;
        const albumArtist = track.album.artist?.name ? track.album.artist : credited[0] || { name: 'Unknown Artist' };
        const key = `${normalize(title) || title}|${normalize(albumArtist.name)}`;
        let album = albums.get(key);
        if (!album) {
            album = { id: null, title, artist: { ...albumArtist }, cover: null, releaseDate: null, tracks: [] };
            albums.set(key, album);
        }
        if (id && (!album.id || isDeviceId(album.id))) album.id = String(id);
        album.cover ||= cover || null;
        album.releaseDate ||= releaseDate || null;
        album.tracks.push(track);
        for (const alias of [id, deviceAlbumId(title, albumArtist.name)]) {
            if (alias) byId.album.set(String(alias), album);
        }
    }
    for (const artist of artists.values()) artist.id ||= deviceArtistId(artist.name);
    for (const album of albums.values()) {
        album.id ||= deviceAlbumId(album.title, album.artist.name);
        album.artist.id ||= deviceArtistId(album.artist.name);
        album.numberOfTracks = album.tracks.length;
        const owners = new Set([album.artist, ...album.tracks.flatMap(artistsOf)].map((a) => normalize(a.name)));
        for (const name of owners) artists.get(name)?.albums.push(album);
    }
    return { tracks, albums: [...albums.values()], artists: [...artists.values()], byId };
}

const library = () => (index ??= build());

/** What pages and cards get: no nested track lists, which would end up in history and favorites. */
const albumInfo = ({ tracks: _tracks, ...album }) => ({ ...album, artist: { ...album.artist } });
const artistInfo = ({ id, name, picture }) => ({ id, name, picture });

export const deviceTracks = () => [...library().tracks];
export const deviceAlbums = () => library().albums.map(albumInfo);
export const deviceArtists = () => library().artists.map(artistInfo);

/** Same shape as MusicAPI.getAlbum(), or null when nothing of it is on the device. */
export function getDeviceAlbum(id) {
    const album = library().byId.album.get(String(id));
    return album ? { album: albumInfo(album), tracks: [...album.tracks] } : null;
}

/** Same shape as MusicAPI.getArtist(), or null when nothing of theirs is on the device. */
export function getDeviceArtist(id) {
    const artist = library().byId.artist.get(String(id));
    return artist
        ? { ...artistInfo(artist), tracks: [...artist.tracks], albums: artist.albums.map(albumInfo), eps: [] }
        : null;
}

function find(items, words, query, nameOf, textOf) {
    return items
        .map((item) => {
            const text = normalize(textOf(item));
            if (!words.every((w) => text.includes(w))) return null;
            const name = normalize(nameOf(item));
            return { item, rank: name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3 };
        })
        .filter(Boolean)
        .sort((a, b) => a.rank - b.rank)
        .map((m) => m.item);
}

export function searchDevice(rawQuery) {
    const query = normalize(rawQuery);
    if (!query) return { tracks: [], albums: [], artists: [] };
    const words = query.split(' ');
    const { tracks, albums, artists } = library();
    const names = (t) =>
        artistsOf(t)
            .map((a) => a.name)
            .join(' ');
    const title = (x) => x.title;
    return {
        tracks: find(tracks, words, query, title, (t) => `${t.title} ${names(t)} ${t.album?.title || ''}`),
        albums: find(albums, words, query, title, (a) => `${a.title} ${a.artist.name}`).map(albumInfo),
        artists: find(
            artists,
            words,
            query,
            (a) => a.name,
            (a) => a.name
        ).map(artistInfo),
    };
}

/** True for anything that plays without a connection. */
export const isOnDevice = (track) => !!track && (track.isLocal || isOffline(track));
