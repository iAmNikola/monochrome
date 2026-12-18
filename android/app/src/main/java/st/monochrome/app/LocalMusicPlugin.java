package st.monochrome.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;

@CapacitorPlugin(name = "LocalMusic")
public class LocalMusicPlugin extends Plugin {

    private static final String PREFS = "monochrome_local_music";
    private static final String TREE_KEY = "tree_uri";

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
        JSArray tracks = new JSArray();
        scanDir(root, tracks, 0);
        JSObject out = new JSObject();
        out.put("tracks", tracks);
        out.put("uri", tree);
        call.resolve(out);
    }

    private int scanDir(DocumentFile dir, JSArray tracks, int counter) {
        DocumentFile[] children = dir.listFiles();
        if (children == null) {
            return counter;
        }
        for (DocumentFile child : children) {
            if (child.isDirectory()) {
                counter = scanDir(child, tracks, counter);
                continue;
            }
            if (!child.isFile()) {
                continue;
            }
            String name = child.getName();
            if (name == null || !isAudioName(name)) {
                continue;
            }
            Uri uri = child.getUri();
            JSObject track = metaFor(uri, name, counter++);
            tracks.put(track);
        }
        return counter;
    }

    private static boolean isAudioName(String name) {
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".mp3")
            || lower.endsWith(".flac")
            || lower.endsWith(".m4a")
            || lower.endsWith(".wav")
            || lower.endsWith(".ogg");
    }

    private JSObject metaFor(Uri uri, String filename, int index) {
        String title = stripExt(filename);
        String artist = "Unknown Artist";
        String album = "Unknown Album";
        long durationMs = 0;
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(getContext(), uri);
            String metaTitle = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
            String metaArtist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
            String metaAlbum = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
            String dur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (metaTitle != null && !metaTitle.isBlank()) title = metaTitle;
            if (metaArtist != null && !metaArtist.isBlank()) artist = metaArtist;
            if (metaAlbum != null && !metaAlbum.isBlank()) album = metaAlbum;
            if (dur != null) {
                try {
                    durationMs = Long.parseLong(dur);
                } catch (NumberFormatException ignored) {
                    durationMs = 0;
                }
            }
        } catch (Exception ignored) {
            /* keep filename fallbacks */
        } finally {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    mmr.release();
                }
            } catch (Exception ignored) {
                /* ignore */
            }
        }
        JSObject track = new JSObject();
        track.put("id", "local-android-" + index + "-" + filename.replaceAll("[^a-zA-Z0-9._-]", "_"));
        track.put("title", title);
        track.put("audioUrl", uri.toString());
        track.put("isLocal", true);
        track.put("duration", durationMs);
        JSObject artistObj = new JSObject();
        artistObj.put("name", artist);
        track.put("artist", artistObj);
        JSObject albumObj = new JSObject();
        albumObj.put("title", album);
        track.put("album", albumObj);
        return track;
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