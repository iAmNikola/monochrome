import { registerPlugin } from '@capacitor/core';

type FfmpegPlugin = {
    transcodeToMp3: (opts: { inputPath: string; outputPath: string; bitrateKbps: number }) => Promise<unknown>;
};

// Never return a plugin from an async function: awaiting the proxy calls a native "then()" and throws.
const ffmpeg = registerPlugin<FfmpegPlugin>('MonochromeFfmpeg');

/** On-device FLAC/WAV to MP3 via native FFmpegKit. Paths are absolute. */
export async function transcodeFileToMp3(inputPath: string, outputPath: string, bitrateKbps = 192): Promise<void> {
    await ffmpeg.transcodeToMp3({ inputPath, outputPath, bitrateKbps });
}
