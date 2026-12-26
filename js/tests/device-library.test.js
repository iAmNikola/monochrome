import { beforeEach, describe, expect, test, vi } from 'vitest';

const downloads = vi.hoisted(() => []);
vi.mock('../offline.js', () => ({
    offlineTracks: () => downloads,
    offlinePath: (t) => t.sharedPath || null,
    isOffline: (t) => downloads.includes(t),
}));

import {
    deviceAlbums,
    deviceArtists,
    deviceArtistId,
    deviceTracks,
    getDeviceAlbum,
    getDeviceArtist,
    searchDevice,
    setLocalTracks,
} from '../device-library.js';

const local = (title, artist, album, path = `Music/${title}.mp3`) => ({
    id: `local-${title}`,
    title,
    artists: [{ id: deviceArtistId(artist), name: artist }],
    album: { title: album },
    path,
    isLocal: true,
});

describe('device library', () => {
    beforeEach(() => {
        downloads.length = 0;
        downloads.push({
            id: 't1',
            title: 'Première',
            sharedPath: 'Music/Monochrome/A/1.mp3',
            artists: [{ id: 'a1', name: 'Sigur Rós' }],
            album: { id: 'al1', title: 'Ágætis', cover: 'c', artist: { id: 'a1', name: 'Sigur Rós' } },
        });
        setLocalTracks([]);
    });

    test('lists a download found again in the Music folder once', () => {
        setLocalTracks([local('Première', 'Sigur Rós', 'Ágætis', 'Music/Monochrome/A/1.mp3')]);
        expect(deviceTracks()).toHaveLength(1);
    });

    test('merges local files into catalog albums and artists', () => {
        setLocalTracks([local('Other', 'sigur ros', 'Agætis')]);
        expect(deviceArtists()).toHaveLength(1);
        expect(deviceAlbums()).toMatchObject([{ id: 'al1', numberOfTracks: 2 }]);
        expect(getDeviceAlbum('al1').tracks).toHaveLength(2);
        expect(getDeviceArtist(deviceArtistId('Sigur Rós')).id).toBe('a1');
    });

    test('does not make albums or artists out of missing tags', () => {
        downloads.length = 0;
        setLocalTracks([local('Untagged', 'Unknown Artist', 'Unknown Album')]);
        expect(deviceAlbums()).toEqual([]);
        expect(deviceArtists()).toEqual([]);
        expect(searchDevice('untagged').tracks).toHaveLength(1);
    });

    test('search ignores accents and case, and puts title matches first', () => {
        setLocalTracks([local('Song', 'Premiere Band', 'X'), local('Premiere', 'Someone', 'Y')]);
        expect(searchDevice('PREMIERE').tracks.map((t) => t.title)).toEqual(['Première', 'Premiere', 'Song']);
        expect(searchDevice('sigur premiere').tracks).toHaveLength(1);
        expect(searchDevice('sigur').artists).toHaveLength(1);
        expect(searchDevice('  ').tracks).toEqual([]);
    });
});
