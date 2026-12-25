package st.monochrome.app;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.ReturnCode;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MonochromeFfmpeg")
public class MonochromeFfmpegPlugin extends Plugin {

    /** Converts to MP3, carrying over tags and the embedded cover. */
    @PluginMethod
    public void transcodeToMp3(PluginCall call) {
        String inputPath = call.getString("inputPath");
        String outputPath = call.getString("outputPath");
        if (inputPath == null || outputPath == null) {
            call.reject("inputPath and outputPath are required");
            return;
        }
        int kbps = call.getInt("bitrateKbps", 192);
        // Argument array, not a command string: file names must never be parsed as options.
        String[] args = {
            "-y", "-i", inputPath,
            "-map", "0:a:0", "-map", "0:v?", "-map_metadata", "0",
            "-c:a", "libmp3lame", "-b:a", kbps + "k", "-ar", "44100",
            "-c:v", "copy", "-disposition:v", "attached_pic",
            "-id3v2_version", "3",
            outputPath
        };
        try {
            FFmpegKit.executeWithArgumentsAsync(args, (session) -> {
                if (ReturnCode.isSuccess(session.getReturnCode())) {
                    call.resolve(new JSObject().put("outputPath", outputPath));
                    return;
                }
                String logs = session.getAllLogsAsString();
                String tail = logs == null ? "unknown" : logs.substring(Math.max(0, logs.length() - 500));
                call.reject("FFmpeg failed: " + tail);
            });
        } catch (LinkageError e) {
            // A native library that won't load should fail this conversion, not the whole app.
            call.reject("FFmpeg is not available: " + e.getMessage());
        }
    }
}
