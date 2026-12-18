const STORAGE_KEY = 'lastfm-pending-scrobbles';
const MAX_PENDING = 100;

export function loadPendingScrobbles() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

export function savePendingScrobbles(list) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(-MAX_PENDING)));
    } catch {
        /* ignore quota */
    }
}

export function enqueuePendingScrobble(entry) {
    const list = loadPendingScrobbles();
    list.push(entry);
    savePendingScrobbles(list);
}

export function dequeuePendingScrobbles(count = 50) {
    const list = loadPendingScrobbles();
    const batch = list.splice(0, count);
    savePendingScrobbles(list);
    return batch;
}