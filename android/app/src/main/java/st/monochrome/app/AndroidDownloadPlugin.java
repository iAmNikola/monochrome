package st.monochrome.app;

import android.util.Base64;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * Saves downloaded audio into app-private storage (legacy base64 path; streaming API in a later phase).
 */
@CapacitorPlugin(name = "AndroidDownload")
public class AndroidDownloadPlugin extends Plugin {

    @PluginMethod
    public void saveDownload(PluginCall call) {
        String base64 = call.getString("data");
        String filename = call.getString("filename");
        String mime = call.getString("mime", "application/octet-stream");

        if (base64 == null || base64.isEmpty() || filename == null || filename.isEmpty()) {
            call.reject("Missing data or filename");
            return;
        }

        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            File dir = new File(getContext().getFilesDir(), "downloads");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Could not create download directory");
                return;
            }
            File out = new File(dir, sanitizeFilename(filename));
            try (FileOutputStream fos = new FileOutputStream(out)) {
                fos.write(bytes);
            }
            call.resolve(
                new com.getcapacitor.JSObject()
                    .put("path", out.getAbsolutePath())
                    .put("mime", mime)
                    .put("size", bytes.length)
            );
        } catch (IllegalArgumentException e) {
            call.reject("Invalid base64 payload", e);
        } catch (IOException e) {
            call.reject("Write failed", e);
        }
    }

    private static String sanitizeFilename(String name) {
        return name.replaceAll("[^a-zA-Z0-9._-]", "_");
    }
}