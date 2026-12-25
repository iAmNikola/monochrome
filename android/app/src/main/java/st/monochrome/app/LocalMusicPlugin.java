package st.monochrome.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalMusic")
public class LocalMusicPlugin extends Plugin {

    private static final String PREFS = "monochrome_local_music";
    private static final String TREE_KEY = "tree_uri";

    private final ExecutorService scanner = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        scanner.shutdownNow();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Activity.MODE_PRIVATE);
    }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onPickFolder");
    }

    @ActivityCallback
    private void onPickFolder(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Folder selection cancelled", "CANCELLED");
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("No folder URI returned");
            return;
        }
        try {
            final int takeFlags =
                result.getData().getFlags()
                    & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            getContext().getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
        } catch (SecurityException e) {
            call.reject("Could not persist folder access", e);
            return;
        }
        prefs().edit().putString(TREE_KEY, treeUri.toString()).apply();
        call.resolve(new JSObject().put("uri", treeUri.toString()));
    }

    @PluginMethod
    public void scanFolder(PluginCall call) {
        String tree = prefs().getString(TREE_KEY, null);
        if (tree == null || tree.isEmpty()) {
            call.reject("No music folder selected", "NO_FOLDER");
            return;
        }
        Uri treeUri = Uri.parse(tree);
        DocumentFile root = DocumentFile.fromTreeUri(getContext(), treeUri);
        if (root == null || !root.isDirectory()) {
            call.reject("Saved folder is no longer accessible", "NO_FOLDER");
            return;
        }
        // Reading tags from hundreds of files takes a while; keep other plugins responsive.
        scanner.execute(() -> {
            try {
                JSArray tracks = new JSArray();
                scanDir(root, tracks);
                call.resolve(new JSObject().put("tracks", tracks).put("uri", tree));
            } catch (RuntimeException e) {
                call.reject("Could not scan the music folder", e);
            }
        });
    }

    private void scanDir(DocumentFile dir, JSArray tracks) {
        for (DocumentFile child : dir.listFiles()) {
            String name = child.getName();
            if (child.isDirectory()) {
                scanDir(child, tracks);
            } else if (name != null && isAudioName(name)) {
                tracks.put(metaFor(child.getUri(), name));
            }
        }
    }

    private static boolean isAudioName(String name) {
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".mp3")
            || lower.endsWith(".flac")
            || lower.endsWith(".m4a")
            || lower.endsWith(".wav")
            || lower.endsWith(".ogg");
    }

    private JSObject metaFor(Uri uri, String filename) {
        String title = stripExt(filename);
        String artist = "Unknown Artist";
        String album = "Unknown Album";
        double seconds = 0;
        String cover = null;
        String id = Integer.toHexString(uri.toString().hashCode());
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(getContext(), uri);
            title = tag(mmr, MediaMetadataRetriever.METADATA_KEY_TITLE, title);
            artist = tag(mmr, MediaMetadataRetriever.METADATA_KEY_ARTIST, artist);
            album = tag(mmr, MediaMetadataRetriever.METADATA_KEY_ALBUM, album);
            seconds = Long.parseLong(tag(mmr, MediaMetadataRetriever.METADATA_KEY_DURATION, "0")) / 1000.0;
            cover = saveCover(mmr.getEmbeddedPicture());
        } catch (RuntimeException ignored) {
            // Unreadable tags: the filename still makes a usable entry.
        } finally {
            try {
                mmr.release();
            } catch (Exception ignored) {
                // Nothing left to clean up.
            }
        }
        return new JSObject()
            .put("id", "local-android-" + id)
            .put("title", title)
            .put("contentUri", uri.toString())
            .put("coverPath", cover)
            .put("duration", seconds)
            .put("artist", artist)
            .put("album", album);
    }

    private static String tag(MediaMetadataRetriever mmr, int key, String fallback) {
        String value = mmr.extractMetadata(key);
        return value == null || value.trim().isEmpty() ? fallback : value;
    }

    /** Named by content, so an album's tracks share one file and rescans reuse it. */
    private String saveCover(byte[] image) {
        if (image == null || image.length == 0) return null;
        File dir = new File(getContext().getCacheDir(), "local-covers");
        File file = new File(dir, Integer.toHexString(Arrays.hashCode(image)) + ".img");
        if (file.isFile()) return file.getAbsolutePath();
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        try {
            MonochromeLibraryPlugin.writeAtomically(file, image);
            return file.getAbsolutePath();
        } catch (IOException e) {
            return null;
        }
    }

    private static String stripExt(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    @PluginMethod
    public void hasFolder(PluginCall call) {
        String tree = prefs().getString(TREE_KEY, null);
        call.resolve(new JSObject().put("selected", tree != null && !tree.isEmpty()).put("uri", tree));
    }
}