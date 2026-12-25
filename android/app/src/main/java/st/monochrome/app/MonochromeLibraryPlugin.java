package st.monochrome.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;

/**
 * Storage backend for js/offline.js: index.json + audio/ + covers/ under files/monochrome/.
 * Files arrive in chunks so a large FLAC never has to exist as one base64 string.
 */
@CapacitorPlugin(name = "MonochromeLibrary")
public class MonochromeLibraryPlugin extends Plugin {

    private static final String[] DIRS = { "audio", "covers", "tmp" };

    /** True once the web layer owns index.json, so the prune worker must keep its hands off. */
    static volatile boolean webLayerActive = false;

    // One thread: chunk appends must stay ordered, and disk work must not block other plugins.
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private interface IoTask {
        void run() throws Exception;
    }

    private void onIo(PluginCall call, String label, IoTask task) {
        io.execute(() -> {
            try {
                task.run();
            } catch (Exception e) {
                call.reject(label + " failed: " + e.getMessage(), e);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        webLayerActive = false;
        io.shutdown();
    }

    static File libraryRoot(Context context) {
        File root = new File(context.getFilesDir(), "monochrome");
        for (String dir : DIRS) {
            //noinspection ResultOfMethodCallIgnored
            new File(root, dir).mkdirs();
        }
        return root;
    }

    static File resolveUnderRoot(File root, String relative) throws IOException {
        if (relative == null || relative.isEmpty()) {
            throw new IOException("Empty path");
        }
        File target = new File(root, relative).getCanonicalFile();
        if (!target.getPath().startsWith(root.getCanonicalPath() + File.separator)) {
            throw new IOException("Path escapes library root");
        }
        return target;
    }

    private File resolve(String relative) throws IOException {
        return resolveUnderRoot(libraryRoot(getContext()), relative);
    }

    static void writeAtomically(File target, byte[] bytes) throws IOException {
        File tmp = new File(target.getPath() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(bytes);
            fos.getFD().sync();
        }
        move(tmp, target);
    }

    private static void move(File from, File to) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
        } else if (!from.renameTo(to)) {
            throw new IOException("Could not move " + from.getName());
        }
    }

    static String readText(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            byte[] bytes = new byte[(int) file.length()];
            int off = 0;
            int n;
            while (off < bytes.length && (n = in.read(bytes, off, bytes.length - off)) > 0) {
                off += n;
            }
            return new String(bytes, 0, off, StandardCharsets.UTF_8);
        }
    }

    /** Everything the web layer needs at startup, in a single bridge call. */
    @PluginMethod
    public void open(PluginCall call) {
        webLayerActive = true;
        onIo(call, "open", () -> {
            File root = libraryRoot(getContext());
            // Leftovers of downloads interrupted by the app being killed.
            File[] stale = new File(root, "tmp").listFiles();
            if (stale != null) {
                for (File f : stale) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            JSArray files = new JSArray();
            for (String dir : new String[] { "audio", "covers" }) {
                File[] children = new File(root, dir).listFiles();
                if (children == null) continue;
                for (File f : children) {
                    if (!f.isFile()) continue;
                    files.put(new JSObject().put("name", dir + "/" + f.getName()).put("size", f.length()));
                }
            }
            File index = new File(root, "index.json");
            call.resolve(
                new JSObject()
                    .put("root", root.getAbsolutePath())
                    .put("files", files)
                    .put("index", index.isFile() ? readText(index) : null)
            );
        });
    }

    @PluginMethod
    public void writeIndex(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("Missing json");
            return;
        }
        onIo(call, "writeIndex", () -> {
            File index = new File(libraryRoot(getContext()), "index.json");
            writeAtomically(index, json.getBytes(StandardCharsets.UTF_8));
            call.resolve();
        });
    }

    /** Keeps an unreadable index around for recovery instead of silently overwriting it. */
    @PluginMethod
    public void quarantineIndex(PluginCall call) {
        onIo(call, "quarantineIndex", () -> {
            File root = libraryRoot(getContext());
            File index = new File(root, "index.json");
            if (index.isFile()) move(index, new File(root, "index.corrupt.json"));
            call.resolve();
        });
    }

    @PluginMethod
    public void writeChunk(PluginCall call) {
        String data = call.getString("data", "");
        boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        onIo(call, "writeChunk", () -> {
            File out = resolve(call.getString("path"));
            try (FileOutputStream fos = new FileOutputStream(out, append)) {
                fos.write(Base64.decode(data, Base64.NO_WRAP));
            }
            call.resolve(new JSObject().put("size", out.length()));
        });
    }

    @PluginMethod
    public void moveFile(PluginCall call) {
        onIo(call, "moveFile", () -> {
            File from = resolve(call.getString("from"));
            File to = resolve(call.getString("to"));
            move(from, to);
            call.resolve(new JSObject().put("size", to.length()));
        });
    }

    @PluginMethod
    public void deleteFiles(PluginCall call) {
        JSONArray paths = call.getArray("paths");
        onIo(call, "deleteFiles", () -> {
            for (int i = 0; paths != null && i < paths.length(); i++) {
                File f = resolve(paths.optString(i, ""));
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void clear(PluginCall call) {
        onIo(call, "clear", () -> {
            File root = libraryRoot(getContext());
            for (String dir : DIRS) {
                File[] children = new File(root, dir).listFiles();
                if (children == null) continue;
                for (File f : children) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            //noinspection ResultOfMethodCallIgnored
            new File(root, "index.json").delete();
            call.resolve();
        });
    }

    @PluginMethod
    public void setRetentionDays(PluginCall call) {
        int days = call.getInt("days", 90);
        getContext()
            .getSharedPreferences(PruneLibraryWorker.PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(PruneLibraryWorker.RETENTION_DAYS_KEY, Math.max(1, days))
            .apply();
        call.resolve();
    }

    /** Publishes a finished tmp/ file to Music/Monochrome so other apps can see it, then removes it. */
    @PluginMethod
    public void exportToMusic(PluginCall call) {
        String filename = safeName(call.getString("filename", ""));
        String folder = safeFolder(call.getString("folder", ""));
        String mime = call.getString("mime", "application/octet-stream");
        if (filename.isEmpty()) {
            call.reject("Missing filename");
            return;
        }
        onIo(call, "exportToMusic", () -> {
            File source = resolve(call.getString("path"));
            try {
                String subdir = folder.isEmpty() ? "Monochrome" : "Monochrome/" + folder;
                String location = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? exportViaMediaStore(source, filename, subdir, mime)
                    : exportToAppMusicDir(source, filename, subdir);
                call.resolve(new JSObject().put("location", location));
            } finally {
                //noinspection ResultOfMethodCallIgnored
                source.delete();
            }
        });
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private String exportViaMediaStore(File source, String filename, String subdir, String mime) throws IOException {
        // Music/ only accepts audio; lyrics and playlists have to live under Download/.
        boolean audio = mime.startsWith("audio/");
        String base = audio ? Environment.DIRECTORY_MUSIC : Environment.DIRECTORY_DOWNLOADS;
        String relativePath = base + "/" + subdir + "/";
        Uri collection = audio
            ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        ContentResolver resolver = getContext().getContentResolver();

        // Downloading the same song again replaces our earlier copy rather than adding "name (1)".
        resolver.delete(
            collection,
            MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?",
            new String[] { relativePath, filename }
        );

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IOException("MediaStore rejected the file");
        try {
            try (InputStream in = new FileInputStream(source); OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("MediaStore returned no stream");
                copy(in, out);
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
        } catch (IOException | RuntimeException e) {
            resolver.delete(uri, null, null);
            throw e;
        }
        return relativePath + filename;
    }

    /** Android 9 and older: avoids asking for full storage access; visible over USB and in file managers. */
    private String exportToAppMusicDir(File source, String filename, String subdir) throws IOException {
        File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_MUSIC), subdir);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Could not create " + dir);
        File target = new File(dir, filename);
        try (InputStream in = new FileInputStream(source); OutputStream out = new FileOutputStream(target)) {
            copy(in, out);
        }
        return target.getAbsolutePath();
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int n;
        while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
    }

    private static String safeFolder(String folder) {
        StringBuilder out = new StringBuilder();
        for (String part : folder.split("/")) {
            String clean = safeName(part);
            if (clean.isEmpty()) continue;
            if (out.length() > 0) out.append('/');
            out.append(clean);
        }
        return out.toString();
    }

    /** Keeps accents and spaces, drops separators and characters FAT/exFAT storage rejects. */
    private static String safeName(String name) {
        String clean = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return clean.replaceAll("^\\.+", "_");
    }
}
