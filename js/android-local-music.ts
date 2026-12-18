import { isAndroidNative } from './native-shell';

type LocalMusicPlugin = {
    pickFolder: () => Promise<{ uri?: string }>;
    scanFolder: () => Promise<{ tracks?: AndroidLocalTrack[]; uri?: string }>;
    hasFolder: () => Promise<{ selected: boolean; uri?: string }>;
};

export type AndroidLocalTrack = {
    id: string;
    title: string;
    audioUrl: string;
    isLocal: boolean;
    duration?: number;
    artist?: { name: string };
    album?: { title: string };
};

let plugin: LocalMusicPlugin | null | undefined;

async function getPlugin(): Promise<LocalMusicPlugin | null> {
    if (plugin !== undefined) {
        return plugin;
    }
    if (!isAndroidNative()) {
        plugin = null;
        return null;
    }
    try {
        const { registerPlugin } = await import('@capacitor/core');
        plugin = registerPlugin<LocalMusicPlugin>('LocalMusic');
        return plugin;
    } catch {
        plugin = null;
        return null;
    }
}

export async function pickAndroidMusicFolder(): Promise<string | null> {
    const p = await getPlugin();
    if (!p) {
        return null;
    }
    const result = await p.pickFolder();
    return result.uri ?? null;
}

export async function scanAndroidMusicFolder(): Promise<AndroidLocalTrack[]> {
    const p = await getPlugin();
    if (!p) {
        return [];
    }
    const result = await p.scanFolder();
    return Array.isArray(result.tracks) ? result.tracks : [];
}

export async function androidMusicFolderSelected(): Promise<boolean> {
    const p = await getPlugin();
    if (!p) {
        return false;
    }
    const result = await p.hasFolder();
    return !!result.selected;
}