package st.monochrome.app;

import android.content.Context;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.util.concurrent.TimeUnit;

public final class LibraryPruneScheduler {

    private static final String WORK_NAME = "monochrome_library_prune";

    private LibraryPruneScheduler() {}

    public static void schedule(Context context) {
        PeriodicWorkRequest request =
            new PeriodicWorkRequest.Builder(PruneLibraryWorker.class, 1, TimeUnit.DAYS)
                .build();
        WorkManager.getInstance(context)
            .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request);
    }
}