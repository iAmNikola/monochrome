/**
 * Android auto-cache policy: keep streamed tracks after a full play and drop the ones that
 * haven't been played for a while. Storage and playback live in offline.js.
 */
import { isAndroidNative } from './native-shell';
import { canSaveOffline, isOffline, pruneOffline, saveOffline } from './offline.js';

const RETENTION_DAYS_DEFAULT = 90;

export function androidAutoCacheEnabled(): boolean {
    if (!isAndroidNative()) return false;
    const v = localStorage.getItem('android-auto-cache');
    return v !== '0' && v !== 'false';
}

export function setAndroidAutoCacheEnabled(enabled: boolean): void {
    localStorage.setItem('android-auto-cache', enabled ? '1' : '0');
}

export function androidLibraryRetentionDays(): number {
    const raw = parseInt(localStorage.getItem('android-library-retention-days') || '', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : RETENTION_DAYS_DEFAULT;
}

/** After a track played to the end, keep it for offline playback. */
export async function autoCacheAfterFullPlay(track: Record<string, unknown> | null, api: unknown): Promise<void> {
    if (!androidAutoCacheEnabled() || !canSaveOffline(track) || isOffline(track)) return;
    const quality = localStorage.getItem('playback-quality') || 'HIGH';
    await saveOffline([track], { api, quality, collection: null, auto: true });
}

export function pruneAndroidLibrary(): Promise<number> {
    if (!isAndroidNative()) return Promise.resolve(0);
    return pruneOffline(androidLibraryRetentionDays());
}
