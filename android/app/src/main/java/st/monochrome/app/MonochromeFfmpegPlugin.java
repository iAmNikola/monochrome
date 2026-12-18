package st.monochrome.app;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MonochromeFfmpeg")
public class MonochromeFfmpegPlugin extends Plugin {

    @PluginMethod
    public void transcodeToMp3(PluginCall call) {
        String inputPath = call.getString("inputPath");
        String outputPath = call.getString("outputPath");
        Integer bitrate = call.getInt("bitrateKbps", 192);

        if (inputPath == null || outputPath == null) {
            call.reject("inputPath and outputPath are required");
            return;
        }

        int kbps = bitrate != null && bitrate > 0 ? bitrate : 192;
        String command =
            String.format(
                "-y -i \"%s\" -map_metadata 0 -c:a libmp3lame -b:a %dk -ar 44100 \"%s\"",
                inputPath,
                kbps,
                outputPath
            );

        FFmpegKit.executeAsync(
            command,
            (FFmpegSession session) -> {
                if (ReturnCode.isSuccess(session.getReturnCode())) {
                    JSObject result = new JSObject();
                    result.put("outputPath", outputPath);
                    call.resolve(result);
                } else {
                    String logs = session.getAllLogsAsString();
                    call.reject("FFmpeg failed: " + (logs != null ? logs.substring(0, Math.min(500, logs.length())) : "unknown"));
                }
            },
            null,
            null
        );
    }
}