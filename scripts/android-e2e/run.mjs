/**
 * End-to-end test of the installed debug APK on a running emulator or phone (USB debugging on).
 *   bun run android:e2e            all scenarios
 *   bun run android:e2e offline    only scenarios whose name contains "offline"
 *
 * WARNING: clears the app's data and deletes Music/Monochrome and Music/Loose first. Catalog and audio requests are answered from fixtures/,
 * so nothing here touches the live service.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebView, adb, sh, until } from './webview.mjs';

const PKG = 'st.monochrome.app';
const here = (p) => new URL(p, import.meta.url).pathname;
const SHOTS = here('../../.tmp/shots/');
const LIB = 'files/monochrome';
mkdirSync(SHOTS, { recursive: true });

const appFile = (path) => adb('exec-out', 'run-as', PKG, 'cat', path);
const publicFile = (path) => adb('exec-out', `cat '/sdcard/${path}'`);
const writeIndex = (index) => {
    const b64 = Buffer.from(JSON.stringify(index)).toString('base64');
    sh(`run-as ${PKG} sh -c 'echo ${b64} | base64 -d > ${LIB}/index.json'`);
};
/** What other apps see: rows of the system's music database. */
const systemMusic = () =>
    sh('content query --uri content://media/external/audio/media --projection title:artist:album:_data');
const readIndex = () => JSON.parse(appFile(`${LIB}/index.json`).toString());
const shot = (name) => execFileSync('sh', ['-c', `adb exec-out screencap -p > "${SHOTS}${name}.png"`]);

function assert(ok, message) {
    if (!ok) throw new Error(message);
}

// --- Fixtures -----------------------------------------------------------------------------------
const COVER = 'https://fixture.test/cover.jpg';
const fixture = (name) => readFileSync(here(`fixtures/${name}`));
const FILES = { flac: fixture('tone.flac'), m4a: fixture('tone.m4a'), cover: fixture('cover.jpg') };
const track = (n, title) => ({
    id: `x:fixture${n}`,
    trackId: `x:fixture${n}`,
    title,
    albumTitle: 'Test Tones',
    releaseId: 'x:fixturealbum',
    artistNames: ['Fixture Artist'],
    artistIds: ['x:fixtureartist'],
    artists: [{ artistId: 'x:fixtureartist', displayName: 'Fixture Artist', name: 'Fixture Artist' }],
    artwork: COVER,
    discNumber: 1,
    trackNumber: n,
    duration: 12000,
    explicit: false,
    isrc: `XXFIX260000${n}`,
    label: 'Fixture',
    playable: true,
    releaseDate: '2026-01-01T00:00:00.000Z',
});
const TRACKS = [track(1, 'Première Tone'), track(2, 'Second Tone'), track(3, 'Third Tone')];

function audioResponse(req, url) {
    const lossless = new URL(url).searchParams.get('q') === 'lossless';
    const body = lossless ? FILES.flac : FILES.m4a;
    const headers = { 'content-type': lossless ? 'audio/flac' : 'audio/mp4', 'accept-ranges': 'bytes' };
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.Range || req.headers.range || '');
    if (!range) return { status: 200, headers, body };
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    headers['content-range'] = `bytes ${from}-${to}/${body.length}`;
    return { status: 206, headers, body: body.subarray(from, to + 1) };
}

// --- App control --------------------------------------------------------------------------------
let page;
let online = true;
let streamHits = 0;

/** Answers everything that isn't bundled with the app; undefined lets the request through. */
function respond(req) {
    const proxied = req.url.includes('_capacitor_http_interceptor_') && new URL(req.url).searchParams.get('u');
    const url = proxied || req.url;
    if (url.startsWith('https://localhost/') || !/^https?:/.test(url)) return undefined;
    if (process.env.VERBOSE) console.log('    [net]', url.slice(0, 160));
    if (!online) return { offline: true };
    if (url.includes('/listen/')) {
        streamHits++;
        return audioResponse(req, url);
    }
    if (url.startsWith(COVER)) return { headers: { 'content-type': 'image/jpeg' }, body: FILES.cover };
    if (/\/catalog\/search\?/.test(url))
        return {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ artists: [], playlists: [], releases: [], topResults: [], tracks: TRACKS }),
        };
    return { status: 404, body: '{}' };
}

function log(type, text) {
    if (type === 'exception' || /\[offline\]|\[download\]/.test(text)) console.log(`    [${type}]`, text.slice(0, 300));
}

/** A made-up, unexpired session: the fixture backend doesn't check it, so no challenge is shown. */
function seedSession() {
    const expires = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem('playback-session', JSON.stringify({ session: 'fixture', expires }));
}

async function launch() {
    page?.close();
    sh(`am force-stop ${PKG}`);
    sh(`am start -W -n ${PKG}/.MainActivity`);
    page = await WebView.attach(PKG, { onRequest: respond, onLog: log, beforeLoad: seedSession });
    await page.waitFor('.page.active');
}

const setNetwork = async (on) => {
    online = on;
    sh(`cmd connectivity airplane-mode ${on ? 'disable' : 'enable'}`);
    await sleep(1500);
};
const audio = () =>
    page.eval(() => {
        const el = document.getElementById('audio-player');
        return { t: el.currentTime, paused: el.paused, src: el.currentSrc, d: el.duration, err: el.error?.message };
    });
const playing = (what) =>
    until(what, async () => {
        const a = await audio();
        assert(!a.err, `audio error: ${a.err}`);
        return !a.paused && a.t > 0.5 && a;
    });
const ROW = '#page-search .track-item';
const LOCAL = '#library-local-container .track-item';
const DOWNLOADED = '#library-offline-container .track-item';

/** The row shows real artwork, not a placeholder or a broken image. */
const coverLoaded = (rows, title) =>
    until(`cover of ${title}`, () =>
        page.eval(
            (sel, txt) => {
                const img = [...document.querySelectorAll(sel)]
                    .find((e) => e.textContent.includes(txt))
                    ?.querySelector('img');
                return img?.complete && img.naturalWidth === 320;
            },
            rows,
            title
        )
    );
/** The media notification is showing with this title and, unless told otherwise, a cover. */
const notification = (title, { cover = true } = {}) =>
    until(`media notification for ${title}`, () => {
        const dump = sh('dumpsys notification --noredact');
        const own = dump.split('NotificationRecord(').filter((n) => n.includes(`pkg=${PKG}`));
        return own.some((n) => n.includes(title) && (!cover || /android\.largeIcon=Icon.*BITMAP/.test(n)));
    });
const pause = () => page.eval(() => document.getElementById('audio-player').pause());

async function search(query = 'tones', expected = TRACKS[0].title) {
    await page.tap('#search-input');
    await page.eval(() => document.querySelector('#page-search .search-tab[data-tab="all"]').click());
    await page.eval(() => (document.getElementById('search-input').value = ''));
    sh(`input text ${query.replaceAll(' ', '%s')}`);
    await sleep(600); // Let suggestions start loading, as they do for someone typing.
    sh('input keyevent KEYCODE_ENTER');
    await page.waitFor(ROW, expected);
}

async function openLibraryTab(tab) {
    await page.eval(() => {
        history.pushState({}, '', '/library');
        dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitFor('#page-library.active');
    await page.tap(`#page-library .search-tab[data-tab="${tab}"]`);
}

async function trackMenu(title, action) {
    await page.tap(ROW, { text: title, within: '.track-menu-btn' });
    await page.tap(`#context-menu li[data-action="${action}"]`);
}

/** Taps a native (non-WebView) button by its label. */
async function tapNative(label) {
    const at = await until(`native button ${label}`, () => {
        sh('uiautomator dump /sdcard/ui.xml');
        const node = sh('cat /sdcard/ui.xml').match(new RegExp(`<node[^>]*text="${label}"[^>]*>`, 'i'))?.[0];
        return node
            ?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
            ?.slice(1)
            .map(Number);
    });
    sh(`input tap ${(at[0] + at[2]) / 2} ${(at[1] + at[3]) / 2}`);
}

// --- Scenarios (each builds on the state the previous ones left) ---------------------------------
const scenarios = {
    async 'search and stream'() {
        await search();
        await coverLoaded(ROW, TRACKS[0].title);
        shot('search');
        await page.tap(ROW, { text: TRACKS[0].title });
        const a = await playing('streamed playback');
        assert(a.src.includes('/listen/'), `expected a stream, got ${a.src}`);
        shot('playing');
    },

    async 'media session and background playback'() {
        const session = await until('media session metadata', () => {
            const dump = sh('dumpsys media_session');
            return dump.includes('Fixture Artist') && dump;
        });
        assert(session.includes(TRACKS[0].title), 'media session has the wrong title');
        sh('input keyevent KEYCODE_HOME');
        const before = (await audio()).t;
        await sleep(3000); // Longer than the search-as-you-type delay, which used to lead back to the results.
        assert((await audio()).t > before + 1, 'playback stopped in the background');
        sh('input keyevent KEYCODE_MEDIA_PAUSE');
        await until('pause from media key', async () => (await audio()).paused);
        await sleep(1000);
        // Must survive a pause, or there is no way to resume. Native code can't load the fixture cover.
        await notification(TRACKS[0].title, { cover: false });
        sh('input keyevent KEYCODE_MEDIA_PLAY');
        await until('resume from media key', async () => !(await audio()).paused);
        sh(`am start -n ${PKG}/.MainActivity`);
    },

    async 'auto-cache after a full play'() {
        await until('auto-cached entry', () => readIndex().tracks.some((t) => t.key === TRACKS[0].id), 40000);
        const e = readIndex().tracks.find((t) => t.key === TRACKS[0].id);
        assert(e.auto === true, 'full plays should be marked as auto-cached');
        assert(e.ext === 'm4a', `AAC should be stored untouched, got ${e.ext}`);
        assert(e.coverFile, 'auto-cached track has no cover');
        await pause();
    },

    async 'download for offline with cover and tags'() {
        await search();
        await trackMenu(TRACKS[1].title, 'toggle-offline');
        const e = await until('download', () => readIndex().tracks.find((t) => t.key === TRACKS[1].id), 60000);
        assert(e.auto === false, 'a deliberate download must not be marked auto');
        assert(e.ext === 'mp3', `lossless should be converted to mp3, got ${e.ext}`);
        const shared = await until('move to the Music folder', () => readIndex().tracks.find((t) => t.path));
        assert(
            shared.path.startsWith('Music/Monochrome/Test Tones - Fixture Artist/'),
            `not in an album folder: ${shared.path}`
        );
        const file = publicFile(shared.path);
        const row = await until('system music library', () =>
            systemMusic()
                .split('\n')
                .find((l) => l.includes(shared.path))
        );
        assert(row.includes('title=Second Tone, artist=Fixture Artist, album=Test Tones'), `other players see: ${row}`);
        assert(file.length === e.size, `size mismatch: index ${e.size}, disk ${file.length}`);
        const head = file.subarray(0, 200000);
        assert(head.subarray(0, 3).toString() === 'ID3', 'no ID3 tag');
        for (const frame of ['TIT2', 'TPE1', 'TALB', 'APIC']) assert(head.includes(frame), `tag ${frame} is missing`);
        await openLibraryTab('offline');
        await page.waitFor(DOWNLOADED, TRACKS[1].title);
        await sleep(3000);
        shot('downloaded');
    },

    async 'offline: cold start plays from storage'() {
        await setNetwork(false);
        await launch();
        await page.waitFor('#home-device-tracks .track-item', TRACKS[1].title);
        await page.waitFor('#home-device-albums .card', 'Test Tones');
        await page.waitFor('#home-device-artists .card', 'Fixture Artist');
        await until('stored cover in the player', () =>
            page.eval(() => document.querySelector('.now-playing-bar .cover')?.naturalWidth > 0)
        );
        await sleep(1000);
        shot('offline-home');
        await openLibraryTab('offline');
        await coverLoaded(DOWNLOADED, TRACKS[1].title);
        const hits = streamHits;
        await page.tap(DOWNLOADED, { text: TRACKS[1].title });
        const a = await playing('offline playback');
        assert(a.src.includes('_capacitor_content_'), `expected the Music folder, got ${a.src}`);
        assert(streamHits === hits, 'offline playback hit the network');
        assert(Math.abs(a.d - 12) < 1, `wrong duration ${a.d}`);
        await page.eval(() => (document.getElementById('audio-player').currentTime = 8));
        await until('seek', async () => (await audio()).t > 8.3);
        await notification(TRACKS[1].title);
        shot('offline-playing');
    },

    async 'offline: next track plays from storage'() {
        const before = (await audio()).src;
        await page.tap('#next-btn');
        await until('next track', async () => (await audio()).src !== before);
        const a = await playing('second offline track');
        assert(a.src.includes('_capacitor_file_'), `expected local storage, got ${a.src}`);
        await pause();
        await setNetwork(true);
    },

    async 'offline: search, album and artist pages'() {
        await setNetwork(false);
        await search('prem', TRACKS[0].title); // Accents don't matter: "Première".
        const rows = await page.eval(
            (sel) => document.querySelectorAll(sel).length,
            '#search-all-container .track-item'
        );
        assert(rows === 1, `expected one match, got ${rows}`);
        await search('test tones', TRACKS[1].title);
        await page.waitFor('#search-all-container .card.artist', 'Fixture Artist');
        await page.eval(() => document.querySelector('#search-all-container .card.artist').scrollIntoView());
        await until('artist picture', () =>
            page.eval(() => {
                const img = document.querySelector('#search-all-container .card.artist img');
                return img.naturalWidth > 0 && img.src.includes('_capacitor_file_');
            })
        );
        await sleep(800);
        shot('offline-search');
        await page.tap('#search-all-container [data-album-id]');
        await page.waitFor('#album-detail-tracklist .track-item', TRACKS[1].title);
        await sleep(2500);
        shot('offline-album');
        await page.tap('#album-detail-producer a');
        await page.waitFor('#artist-detail-tracks .track-item', TRACKS[1].title);
        await page.waitFor('#artist-detail-albums .card', 'Test Tones');
        await sleep(800);
        shot('offline-artist');
        await setNetwork(true);
    },

    async 'home returns to normal online'() {
        await page.eval(() => {
            history.pushState({}, '', '/');
            dispatchEvent(new PopStateEvent('popstate'));
        });
        await page.waitFor('.home-header-tabs');
        assert(
            await page.eval(() => !document.getElementById('home-device').offsetParent),
            'still showing offline Home'
        );
    },

    async 'prune keeps deliberate downloads'() {
        sh(`am force-stop ${PKG}`);
        const index = readIndex();
        for (const t of index.tracks) t.lastPlayedAt = t.addedAt = Date.now() - 100 * 86400e3;
        writeIndex(index);
        await launch();
        await until('prune', () => readIndex().tracks.length === 1);
        const [kept] = readIndex().tracks;
        assert(kept.key === TRACKS[1].id, 'pruned the wrong track');
        const files = sh(`run-as ${PKG} find ${LIB} -type f`);
        assert(files.includes(kept.coverFile), 'pruning removed a cover that is still in use');
        publicFile(kept.path);
        assert(files.split('\n').length === 2, `leftover files:\n${files}`);
    },

    async 'downloads from older versions move to the Music folder'() {
        sh(`am force-stop ${PKG}`);
        const index = readIndex();
        const [old] = index.tracks;
        sh(`cat "/sdcard/${old.path}" | run-as ${PKG} sh -c 'cat > ${LIB}/audio/old.mp3'`);
        sh(`content delete --uri ${old.file}`);
        old.file = 'audio/old.mp3';
        delete old.path;
        writeIndex(index);
        await launch();
        const moved = await until('move', () => readIndex().tracks.find((t) => t.path));
        assert(publicFile(moved.path).length === moved.size, 'moved file is incomplete');
        await until('cleanup', () => !sh(`run-as ${PKG} find ${LIB}/audio -type f`));
    },

    async 'local music folder'() {
        adb('push', here('fixtures/tone.flac'), '/sdcard/Music/Loose/Loose Tone.flac');
        await openLibraryTab('local');
        await page.tap('#select-local-folder-btn');
        await until('folder picker', () => sh('dumpsys activity activities').includes('documentsui'));
        await sleep(1500);
        const ui = sh('uiautomator dump /sdcard/ui.xml && cat /sdcard/ui.xml');
        if (ui.includes('text="Music"')) await tapNative('Music');
        await sleep(1000);
        await tapNative('Use this folder');
        await tapNative('Allow');
        await page.waitFor(LOCAL, 'Loose Tone');
        await coverLoaded(LOCAL, TRACKS[1].title);
        await page.tap(LOCAL, { text: 'Loose Tone' });
        const a = await playing('local file playback');
        assert(a.src.includes('_capacitor_content_'), `unexpected source ${a.src}`);
        shot('local');
    },

    async 'local music survives a restart'() {
        await launch();
        await until('saved tracks', () => page.eval(() => window.localFilesCache?.length === 2));
        const again = await page.eval(() => window.Capacitor.nativePromise('LocalMusic', 'scanFolder', {}));
        assert(again.changed === false, 'an unchanged folder was read again');
        adb('push', here('fixtures/tone.m4a'), '/sdcard/Music/Loose/New Tone.m4a');
        await openLibraryTab('local');
        await page.waitFor(LOCAL, 'New Tone');
    },

    async 'online search includes local files, once each'() {
        await search('tone', 'Loose Tone');
        await page.waitFor('#search-all-container .track-item', TRACKS[2].title);
        const seen = await page.eval(
            () =>
                [...document.querySelectorAll('#search-device-container .track-item')].filter((e) =>
                    e.textContent.includes('Second Tone')
                ).length
        );
        assert(seen === 1, `a download in the Music folder is listed ${seen} times`);
        await page.eval(() => document.activeElement.blur());
        await sleep(1500);
        shot('search-all');
        await page.tap('#page-search .search-tab[data-tab="albums"]');
        await page.waitFor('#search-albums-container .card', 'Test Tones');
    },

    async 'remove download'() {
        await search();
        await trackMenu(TRACKS[1].title, 'toggle-offline');
        await until('removal', () => readIndex().tracks.length === 0);
        assert(!systemMusic().includes('Second Tone'), 'the song is still in the Music folder');
        const left = sh(`run-as ${PKG} find ${LIB}/audio ${LIB}/covers -type f`);
        assert(!left, `files left behind:\n${left}`);
    },
};

const only = process.argv[2];
assert(adb('devices').toString().includes('\tdevice'), 'No device: start an emulator or connect a phone first');
sh(`pm clear ${PKG}`);
adb('logcat', '-b', 'crash', '-c');
sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
sh('content delete --uri content://media/external/audio/media --where "_data LIKE \'%/Music/Monochrome/%\'"');
sh('rm -rf /sdcard/Music/Monochrome /sdcard/Music/Loose; mkdir -p /sdcard/Music/Loose');
let failed = 0;
try {
    await setNetwork(true);
    await launch();
    for (const [name, run] of Object.entries(scenarios)) {
        if (only && !name.includes(only)) continue;
        try {
            await run();
            console.log(`ok   ${name}`);
        } catch (e) {
            failed++;
            shot(`FAIL-${name.replace(/\W+/g, '-')}`);
            console.log(`FAIL ${name}\n    ${e.message.split('\n').slice(0, 6).join('\n    ')}`);
            const crash = adb('logcat', '-b', 'crash', '-d').toString().trim();
            if (crash) console.log(`    crash log:\n${crash.slice(0, 3000)}`);
            // Give the next scenario a running, online app.
            await setNetwork(true);
            await launch();
        }
    }
} finally {
    await setNetwork(true).catch(() => {});
}
console.log(failed ? `${failed} scenario(s) failed` : 'All scenarios passed');
process.exit(failed ? 1 : 0);
