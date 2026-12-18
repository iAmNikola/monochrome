package st.monochrome.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.File;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** Daily prune of library tracks not played within the retention window (default 90 days). */
public class PruneLibraryWorker extends Worker {

    public static final String PREFS = "monochrome_library";
    public static final String RETENTION_DAYS_KEY = "retention_days";

    public PruneLibraryWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @Override
    @NonNull
    public Result doWork() {
        try {
            int days =
                getApplicationContext()
                    .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .getInt(RETENTION_DAYS_KEY, 90);
            long cutoff = System.currentTimeMillis() - (long) days * 24L * 60L * 60L * 1000L;
            File root = new File(getApplicationContext().getFilesDir(), "monochrome");
            File indexFile = new File(root, "index.json");
            if (!indexFile.isFile()) {
                return Result.success();
            }
            String raw = new String(java.nio.file.Files.readAllBytes(indexFile.toPath()), StandardCharsets.UTF_8);
            JSONObject index = new JSONObject(raw);
            JSONArray tracks = index.optJSONArray("tracks");
            if (tracks == null) {
                return Result.success();
            }
            JSONArray kept = new JSONArray();
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject e = tracks.optJSONObject(i);
                if (e == null) {
                    continue;
                }
                long last = e.optLong("lastPlayedAt", e.optLong("addedAt", 0L));
                if (last >= cutoff) {
                    kept.put(e);
                    continue;
                }
                deleteRelative(root, e.optString("file", ""));
                deleteRelative(root, e.optString("coverFile", ""));
            }
            index.put("tracks", kept);
            index.put("version", 1);
            try (java.io.FileOutputStream fos = new java.io.FileOutputStream(indexFile, false)) {
                fos.write(index.toString().getBytes(StandardCharsets.UTF_8));
            }
            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        }
    }

    private static void deleteRelative(File root, String rel) {
        if (rel == null || rel.isEmpty() || rel.contains("..")) {
            return;
        }
        File f = new File(root, rel.replace('\\', '/'));
        if (f.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }
}