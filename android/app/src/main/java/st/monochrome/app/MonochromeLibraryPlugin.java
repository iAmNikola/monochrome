package st.monochrome.app;

import android.content.Context;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** App-private music library: index.json + audio/ + covers/ under files/monochrome/. */
@CapacitorPlugin(name = "MonochromeLibrary")
public class MonochromeLibraryPlugin extends Plugin {

    private File libraryRoot() {
        File root = new File(getContext().getFilesDir(), "monochrome");
        new File(root, "audio").mkdirs();
        new File(root, "covers").mkdirs();
        return root;
    }

    private File resolveUnderRoot(String relative) throws IOException {
        if (relative == null || relative.isEmpty()) {
            throw new IOException("Empty path");
        }
        String clean = relative.replace('\\', '/');
        if (clean.startsWith("/") || clean.contains("..")) {
            throw new IOException("Invalid path");
        }
        File target = new File(libraryRoot(), clean);
        File canonicalRoot = libraryRoot().getCanonicalFile();
        File canonicalTarget = target.getCanonicalFile();
        if (!canonicalTarget.getPath().startsWith(canonicalRoot.getPath())) {
            throw new IOException("Path escapes library root");
        }
        return target;
    }

    @PluginMethod
    public void readIndex(PluginCall call) {
        File index = new File(libraryRoot(), "index.json");
        JSObject ret = new JSObject();
        if (!index.isFile()) {
            ret.put("json", "{\"version\":1,\"tracks\":[]}");
            call.resolve(ret);
            return;
        }
        try {
            String json = new String(Files.readAllBytes(index.toPath()), StandardCharsets.UTF_8);
            ret.put("json", json);
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("readIndex failed", e);
        }
    }

    @PluginMethod
    public void writeIndex(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("Missing json");
            return;
        }
        File index = new File(libraryRoot(), "index.json");
        try {
            try (FileOutputStream fos = new FileOutputStream(index, false)) {
                fos.write(json.getBytes(StandardCharsets.UTF_8));
            }
            call.resolve();
        } catch (IOException e) {
            call.reject("writeIndex failed", e);
        }
    }

    @PluginMethod
    public void writeFileBase64(PluginCall call) {
        String relative = call.getString("path");
        String base64 = call.getString("data");
        if (base64 == null || base64.isEmpty() || relative == null || relative.isEmpty()) {
            call.reject("Missing path or data");
            return;
        }
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            File out = resolveUnderRoot(relative);
            File parent = out.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) {
                call.reject("Could not create parent directory");
                return;
            }
            try (FileOutputStream fos = new FileOutputStream(out)) {
                fos.write(bytes);
            }
            JSObject ret = new JSObject();
            ret.put("absolutePath", out.getAbsolutePath());
            ret.put("size", bytes.length);
            call.resolve(ret);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid base64", e);
        } catch (IOException e) {
            call.reject("Write failed", e);
        }
    }

    @PluginMethod
    public void deleteRelativePaths(PluginCall call) {
        try {
            org.json.JSONArray arr = call.getArray("paths");
            if (arr == null) {
                call.resolve();
                return;
            }
            for (int i = 0; i < arr.length(); i++) {
                String rel = arr.optString(i, "");
                if (rel.isEmpty()) {
                    continue;
                }
                File f = resolveUnderRoot(rel);
                if (f.exists() && !f.delete()) {
                    // best effort
                }
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("delete failed", e);
        }
    }

    @PluginMethod
    public void setRetentionDays(PluginCall call) {
        int days = call.getInt("days", 90);
        if (days < 1) {
            days = 90;
        }
        getContext()
            .getSharedPreferences(PruneLibraryWorker.PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(PruneLibraryWorker.RETENTION_DAYS_KEY, days)
            .apply();
        call.resolve();
    }

    @PluginMethod
    public void getAbsolutePath(PluginCall call) {
        String relative = call.getString("path");
        if (relative == null || relative.isEmpty()) {
            call.reject("Missing path");
            return;
        }
        try {
            File f = resolveUnderRoot(relative);
            JSObject ret = new JSObject();
            ret.put("absolutePath", f.getAbsolutePath());
            ret.put("exists", f.isFile());
            ret.put("size", f.isFile() ? f.length() : 0);
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("Invalid path", e);
        }
    }
}