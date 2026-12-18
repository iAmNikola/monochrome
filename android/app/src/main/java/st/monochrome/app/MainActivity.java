package st.monochrome.app;

import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BackgroundAudioPlugin.class);
        registerPlugin(AndroidDownloadPlugin.class);
        registerPlugin(MonochromeFfmpegPlugin.class);
        registerPlugin(LocalMusicPlugin.class);
        registerPlugin(PlaybackChallengePlugin.class);
        registerPlugin(MonochromeLibraryPlugin.class);
        super.onCreate(savedInstanceState);
        configureWebViewForPlayback();
        try {
            LibraryPruneScheduler.schedule(this);
        } catch (Exception ignored) {
            // WorkManager unavailable — JS startup prune still runs.
        }
    }

    /** Cloudflare Turnstile (playback session) needs third-party cookies in the WebView. */
    private void configureWebViewForPlayback() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView == null) {
                return;
            }
            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);
        } catch (Exception ignored) {
            // Bridge not ready — playback session may still work with inline Turnstile.
        }
    }
}
