import { isAndroidNative } from './native-shell';

type FfmpegPlugin = {
    transcodeToMp3: (opts: {
        inputPath: string;
        outputPath: string;
        bitrateKbps?: number;
    }) => Promise<{ outputPath?: string }>;
};

let plugin: FfmpegPlugin | null | undefined;

async function getFfmpegPlugin(): Promise<FfmpegPlugin | null> {
    if (plugin !== undefined) {
        return plugin;
    }
    if (!isAndroidNative()) {
        plugin = null;
        return null;
    }
    try {
        const { registerPlugin } = await import('@capacitor/core');
        plugin = registerPlugin<FfmpegPlugin>('MonochromeFfmpeg');
        return plugin;
    } catch {
        plugin = null;
        return null;
    }
}

/** On-device FLAC (etc.) → MP3 via native FFmpegKit. */
export async function transcodeFileToMp3(
    inputPath: string,
    outputPath: string,
    bitrateKbps = 192
): Promise<string> {
    const ff = await getFfmpegPlugin();
    if (!ff) {
        throw new Error('Native FFmpeg not available');
    }
    const result = await ff.transcodeToMp3({ inputPath, outputPath, bitrateKbps });
    return result.outputPath || outputPath;
}