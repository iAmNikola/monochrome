package st.monochrome.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.MediaMetadataRetriever;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "LocalMusic")
public class LocalMusicPlugin extends Plugin {

    private static final String PREFS = "monochrome_local_music";
    private static final String TREE_KEY = "tree_uri";

    private static final int CACHE_VERSION = 1;
    private static final int BATCH = 100;

    private final ExecutorService scanner = Executors.newSingleThreadExecutor();
    private final ExecutorService tagReaders = Executors.newFixedThreadPool(4);

    @Override
    protected void handleOnDestroy() {
        scanner.shutdownNow();
        tagReaders.shutdownNow();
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

    /** The last scan's result, available right away at startup. */
    @PluginMethod
    public void cachedTracks(PluginCall call) {
        scanner.execute(() -> call.resolve(new JSObject().put("tracks", readCache(prefs().getString(TREE_KEY, "")))));
    }

    /** Lists the folder and reads tags only from files that are new or changed since the last scan. */
    @PluginMethod
    public void scanFolder(PluginCall call) {
        String tree = prefs().getString(TREE_KEY, null);
        if (tree == null || tree.isEmpty()) {
            call.reject("No music folder selected", "NO_FOLDER");
            return;
        }
        scanner.execute(() -> {
            try {
                JSONArray known = readCache(tree);
                Map<String, JSONObject> byUri = new HashMap<>();
                for (int i = 0; i < known.length(); i++) {
                    JSONObject t = known.getJSONObject(i);
                    byUri.put(t.getString("contentUri"), t);
                }

                Uri treeUri = Uri.parse(tree);
                List<AudioFile> found = new ArrayList<>();
                listAudio(treeUri, DocumentsContract.getTreeDocumentId(treeUri), found);

                JSONArray tracks = new JSONArray();
                List<AudioFile> toRead = new ArrayList<>();
                for (AudioFile f : found) {
                    JSONObject t = byUri.get(f.uri.toString());
                    if (t != null && t.optLong("size") == f.size && t.optLong("modified") == f.modified && coverExists(t)) {
                        tracks.put(t);
                    } else {
                        toRead.add(f);
                    }
                }
                boolean changed = !toRead.isEmpty() || tracks.length() != known.length();
                for (int from = 0; from < toRead.size(); from += BATCH) {
                    List<Callable<JSObject>> jobs = new ArrayList<>();
                    for (AudioFile f : toRead.subList(from, Math.min(from + BATCH, toRead.size()))) {
                        jobs.add(() -> metaFor(f));
                    }
                    for (Future<JSObject> job : tagReaders.invokeAll(jobs)) tracks.put(job.get());
                    // Saved as it goes, so closing the app during a long first scan loses little.
                    writeCache(tree, tracks);
                }
                if (changed) {
                    writeCache(tree, tracks);
                    deleteUnusedCovers(tracks);
                }
                call.resolve(new JSObject().put("tracks", tracks).put("changed", changed).put("uri", tree));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                call.reject("Scan interrupted");
            } catch (Exception e) {
                call.reject("Could not scan the music folder", e);
            }
        });
    }

    private static class AudioFile {

        Uri uri;
        String path;
        String name;
        long size;
        long modified;
    }

    /** One query per folder; DocumentFile would need several per file. */
    private void listAudio(Uri tree, String folderId, List<AudioFile> out) throws IOException {
        String[] columns = {
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED
        };
        List<String> folders = new ArrayList<>();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folderId);
        try (Cursor c = getContext().getContentResolver().query(children, columns, null, null, null)) {
            // Must fail rather than look empty, or the saved list would be thrown away.
            if (c == null) throw new IOException("Folder is not accessible");
            while (c.moveToNext()) {
                String id = c.getString(0);
                String name = c.getString(1);
                if (Document.MIME_TYPE_DIR.equals(c.getString(2))) {
                    folders.add(id);
                } else if (name != null && isAudioName(name)) {
                    AudioFile f = new AudioFile();
                    f.uri = DocumentsContract.buildDocumentUriUsingTree(tree, id);
                    f.path = id.substring(id.indexOf(':') + 1);
                    f.name = name;
                    f.size = c.getLong(3);
                    f.modified = c.getLong(4);
                    out.add(f);
                }
            }
        }
        for (String id : folders) listAudio(tree, id, out);
    }

    private File cacheFile() {
        return new File(getContext().getFilesDir(), "local-music.json");
    }

    private JSONArray readCache(String tree) {
        try {
            JSONObject cache = new JSONObject(MonochromeLibraryPlugin.readText(cacheFile()));
            if (cache.getInt("version") == CACHE_VERSION && tree.equals(cache.getString("tree"))) {
                return cache.getJSONArray("tracks");
            }
        } catch (IOException | JSONException ignored) {
            // No scan yet, or an unreadable cache: the next scan rebuilds it.
        }
        return new JSONArray();
    }

    private void writeCache(String tree, JSONArray tracks) throws IOException, JSONException {
        JSONObject cache = new JSONObject().put("version", CACHE_VERSION).put("tree", tree).put("tracks", tracks);
        MonochromeLibraryPlugin.writeAtomically(cacheFile(), cache.toString().getBytes(StandardCharsets.UTF_8));
    }

    private File coverDir() {
        return new File(getContext().getFilesDir(), "local-covers");
    }

    private static boolean coverExists(JSONObject track) {
        String cover = track.optString("coverPath", "");
        return cover.isEmpty() || new File(cover).isFile();
    }

    private void deleteUnusedCovers(JSONArray tracks) {
        Set<String> used = new HashSet<>();
        for (int i = 0; i < tracks.length(); i++) used.add(tracks.optJSONObject(i).optString("coverPath", ""));
        File[] files = coverDir().listFiles();
        if (files == null) return;
        for (File f : files) {
            //noinspection ResultOfMethodCallIgnored
            if (!used.contains(f.getAbsolutePath())) f.delete();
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

    private JSObject metaFor(AudioFile file) {
        Uri uri = file.uri;
        String title = stripExt(file.name);
        String artist = "Unknown Artist";
        String album = "Unknown Album";
        String albumArtist = null;
        String year = null;
        int trackNumber = 0;
        int discNumber = 1;
        double seconds = 0;
        String cover = null;
        String id = Integer.toHexString(uri.toString().hashCode());
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(getContext(), uri);
            title = tag(mmr, MediaMetadataRetriever.METADATA_KEY_TITLE, title);
            artist = tag(mmr, MediaMetadataRetriever.METADATA_KEY_ARTIST, artist);
            album = tag(mmr, MediaMetadataRetriever.METADATA_KEY_ALBUM, album);
            albumArtist = tag(mmr, MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST, null);
            year = tag(mmr, MediaMetadataRetriever.METADATA_KEY_YEAR, null);
            trackNumber = leadingNumber(tag(mmr, MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER, ""), 0);
            discNumber = leadingNumber(tag(mmr, MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER, ""), 1);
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
            .put("album", album)
            .put("albumArtist", albumArtist)
            .put("year", year)
            .put("trackNumber", trackNumber)
            .put("discNumber", discNumber)
            .put("path", file.path)
            .put("size", file.size)
            .put("modified", file.modified);
    }

    /** "3" and "3/12" are both track 3. */
    private static int leadingNumber(String value, int fallback) {
        String digits = value.trim().replaceFirst("\\D.*$", "");
        return digits.isEmpty() || digits.length() > 4 ? fallback : Integer.parseInt(digits);
    }

    private static String tag(MediaMetadataRetriever mmr, int key, String fallback) {
        String value = mmr.extractMetadata(key);
        return value == null || value.trim().isEmpty() ? fallback : value;
    }

    /** Named by content, so an album's tracks share one file and rescans reuse it. */
    private synchronized String saveCover(byte[] image) {
        if (image == null || image.length == 0) return null;
        File dir = coverDir();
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