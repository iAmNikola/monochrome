import { clearPlaybackSession, ensurePlaybackSession, withPlaybackSession } from './playback-session.js';

/** Quick Range probe so <audio> does not ingest JSON 401 bodies as "unsupported source". */
export async function assertPlaybackStreamReachable(streamUrl) {
    if (!streamUrl || typeof streamUrl !== 'string') return streamUrl;
    let url = streamUrl;
    const probe = async () =>
        fetch(url, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            cache: 'no-store',
        });

    let res = await probe();
    if (res.status === 401) {
        clearPlaybackSession();
        await ensurePlaybackSession({ required: true });
        url = withPlaybackSession(streamUrl);
        res = await probe();
        if (res.status === 401) {
            throw new Error('Playback verification expired. Try playing again.');
        }
    }
    if (!res.ok && res.status !== 206) {
        throw new Error(`Stream unavailable (${res.status})`);
    }
    return url;
}