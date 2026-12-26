// Where offline.js keeps its files. Desktop uses the Tauri commands, the Android app its own plugin.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isAndroidNative } from './native-shell.ts';
import { transcodeFileToMp3 } from './android-transcode.ts';

const T = typeof window !== 'undefined' ? window.__TAURI_INTERNALS__ : null;

// Multiple of 3 so every chunk is valid base64 on its own.
const CHUNK_BYTES = 768 * 1024;

function tauriBackend() {
    const invoke = (cmd, args, options) => T.invoke(cmd, args, options);
    let dir = null;
    const pathOf = (file) => {
        const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
        return dir.endsWith(sep) ? dir + file : dir + sep + file;
    };
    return {
        async open() {
            dir = await invoke('offline_dir');
            const [index, files] = await Promise.all([invoke('offline_index_read'), invoke('offline_files')]);
            return { index, files };
        },
        audioName: (name) => name,
        coverName: (name) => name,
        url: (file) => T.convertFileSrc(pathOf(file), 'asset'),
        writeIndex: (index) => invoke('offline_index_write', { index }),
        async save(name, blob) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            return invoke('offline_save', bytes, { headers: { 'x-name': name } });
        },
        remove: (names) => invoke('offline_delete', { names }),
        clear: () => invoke('offline_clear'),
    };
}

/** Songs in the phone's shared Music folder are known by their content:// uri. */
export const isShared = (file) => String(file).startsWith('content://');

export function toBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(/** @type {string} */ (reader.result).split(',')[1] || '');
        reader.onerror = () => reject(reader.error || new Error('Could not read file data'));
        reader.readAsDataURL(blob);
    });
}

let androidPlugin = null;
const library = () => (androidPlugin ??= registerPlugin('MonochromeLibrary'));

async function writeTemp(blob, ext) {
    const path = `tmp/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    try {
        for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
            const data = await toBase64(blob.slice(at, at + CHUNK_BYTES));
            await library().writeChunk({ path, data, append: at > 0 });
        }
    } catch (e) {
        await library()
            .deleteFiles({ paths: [path] })
            .catch(() => {});
        throw e;
    }
    return path;
}

function androidBackend() {
    let root = null;
    return {
        async open() {
            const { root: dir, files, index: json, shared, sharedListed } = await library().open();
            root = dir;
            this.canShare = shared;
            let index = null;
            if (json) {
                try {
                    index = JSON.parse(json);
                } catch (e) {
                    console.warn('[offline] index is unreadable, keeping a copy', e);
                    await library().quarantineIndex();
                    // Without an index every file looks orphaned; don't let the caller delete them all.
                    return { index: null, files: [] };
                }
            }
            const sizes = files.map((f) => [f.name, f.size]);
            if (!sharedListed) {
                // Shared storage couldn't be read this time; that doesn't mean the songs are gone.
                for (const e of index?.tracks || []) if (isShared(e.file)) sizes.push([e.file, e.size]);
            }
            return { index, files: sizes };
        },
        audioName: (name) => `audio/${name}`,
        coverName: (name) => `covers/${name}`,
        url: (file) => Capacitor.convertFileSrc(isShared(file) ? file : `${root}/${file}`),
        writeIndex: (index) => library().writeIndex({ json: JSON.stringify(index) }),
        async save(name, blob) {
            const temp = await writeTemp(blob, 'part');
            const { size } = await library().moveFile({ from: temp, to: name });
            return size;
        },
        /** Lossless audio in, MP3 with the same tags and cover out. */
        async saveAsMp3(name, blob, ext, kbps) {
            const source = await writeTemp(blob, ext);
            const target = source.replace(/\.[^.]+$/, '.out.mp3');
            try {
                await transcodeFileToMp3(`${root}/${source}`, `${root}/${target}`, kbps);
                const { size } = await library().moveFile({ from: target, to: name });
                return size;
            } finally {
                await library()
                    .deleteFiles({ paths: [source, target] })
                    .catch(() => {});
            }
        },
        /** Copies a song to the phone's Music folder; the returned uri then takes the place of its name. */
        share: (name, { folder, filename, mime }) => library().share({ path: name, folder, filename, mime }),
        remove: (names) => library().deleteFiles({ paths: names }),
        clear: () => library().clear(),
        setRetentionDays: (days) => library().setRetentionDays({ days }),
    };
}

/** Puts a file that isn't part of the library (lyrics, exports) in a shared Monochrome folder. */
export async function exportToMusicFolder(blob, filename, folder = '') {
    const path = await writeTemp(blob, 'part');
    const mime = blob.type || 'application/octet-stream';
    const { location } = await library().exportToMusic({ path, filename, folder, mime });
    return location;
}

export const offlineBackend =
    T && typeof T.convertFileSrc === 'function' ? tauriBackend() : isAndroidNative() ? androidBackend() : null;
