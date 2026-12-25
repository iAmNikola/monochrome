package st.monochrome.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Daily prune of auto-cached tracks not played within the retention window (default 90 days),
 * for when the app is not opened. Mirrors pruneOffline() in js/offline.js: tracks the user
 * downloaded on purpose ("auto": false) are never removed.
 */
public class PruneLibraryWorker extends Worker {

    public static final String PREFS = "monochrome_library";
    public static final String RETENTION_DAYS_KEY = "retention_days";

    public PruneLibraryWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @Override
    @NonNull
    public Result doWork() {
        // While the app is open it holds the index in memory and prunes on its own.
        if (MonochromeLibraryPlugin.webLayerActive) return Result.success();
        try {
            int days = getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getInt(RETENTION_DAYS_KEY, 90);
            long cutoff = System.currentTimeMillis() - days * 24L * 60L * 60L * 1000L;
            File root = MonochromeLibraryPlugin.libraryRoot(getApplicationContext());
            File indexFile = new File(root, "index.json");
            if (!indexFile.isFile()) return Result.success();

            JSONObject index = new JSONObject(MonochromeLibraryPlugin.readText(indexFile));
            JSONArray tracks = index.optJSONArray("tracks");
            if (tracks == null) return Result.success();

            JSONArray kept = new JSONArray();
            Set<String> stale = new HashSet<>();
            Set<String> used = new HashSet<>();
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject e = tracks.optJSONObject(i);
                if (e == null) continue;
                long last = e.optLong("lastPlayedAt", e.optLong("addedAt", 0L));
                boolean keep = !e.optBoolean("auto", true) || last >= cutoff;
                if (keep) kept.put(e);
                Set<String> target = keep ? used : stale;
                target.add(e.optString("file", ""));
                target.add(e.optString("coverFile", ""));
            }
            if (kept.length() == tracks.length()) return Result.success();

            index.put("tracks", kept);
            MonochromeLibraryPlugin.writeAtomically(indexFile, index.toString().getBytes(StandardCharsets.UTF_8));
            // Tracks of one album share a cover file, so only drop files nothing else points at.
            stale.removeAll(used);
            for (String rel : stale) delete(root, rel);
            return Result.success();
        } catch (Exception e) {
            return Result.failure();
        }
    }

    private static void delete(File root, String rel) {
        if (rel.isEmpty()) return;
        try {
            //noinspection ResultOfMethodCallIgnored
            MonochromeLibraryPlugin.resolveUnderRoot(root, rel).delete();
        } catch (IOException ignored) {
            // Path outside the library: never touch it.
        }
    }
}
