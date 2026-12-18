package st.monochrome.app;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Runs Cloudflare Turnstile on a chromeless WebView with base URL https://monochrome.st/
 * so the widget hostname matches the site key (https://localhost always errors).
 */
@CapacitorPlugin(name = "PlaybackChallenge")
public class PlaybackChallengePlugin extends Plugin {

    private static final String CHALLENGE_BASE_URL = "https://monochrome.st/";
    private static final long TIMEOUT_MS = 75_000;

    private PluginCall pendingCall;
    private Dialog dialog;
    private WebView challengeWebView;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable timeoutRunnable;

    @PluginMethod
    public void requestToken(PluginCall call) {
        if (pendingCall != null) {
            call.reject("Challenge already in progress");
            return;
        }
        pendingCall = call;
        getActivity().runOnUiThread(this::openChallengeDialog);
        timeoutRunnable = () -> finishWithError("challenge timed out");
        handler.postDelayed(timeoutRunnable, TIMEOUT_MS);
    }

    private void openChallengeDialog() {
        String html = readChallengeHtml();
        if (html == null) {
            finishWithError("challenge page missing from app bundle");
            return;
        }

        challengeWebView = new WebView(getContext());
        WebSettings settings = challengeWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(challengeWebView, true);

        challengeWebView.setBackgroundColor(Color.TRANSPARENT);
        challengeWebView.setWebViewClient(new WebViewClient());
        challengeWebView.addJavascriptInterface(new ChallengeBridge(), "PlaybackChallengeBridge");
        challengeWebView.loadDataWithBaseURL(CHALLENGE_BASE_URL, html, "text/html", "UTF-8", null);

        LinearLayout root = new LinearLayout(getContext());
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(24, 24, 24, 16);
        root.setBackgroundColor(0xFF111111);
        challengeWebView.setLayoutParams(
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (int) (180 * getContext().getResources().getDisplayMetrics().density))
        );
        root.addView(challengeWebView);

        Button cancel = new Button(getContext());
        cancel.setText("Cancel");
        cancel.setOnClickListener(v -> finishWithError("challenge cancelled"));
        root.addView(cancel);

        dialog = new Dialog(getContext(), android.R.style.Theme_DeviceDefault_Dialog);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setContentView(root);
        dialog.setCancelable(true);
        dialog.setOnCancelListener(d -> finishWithError("challenge cancelled"));
        dialog.setOnDismissListener(d -> cleanup(false));

        Window window = dialog.getWindow();
        if (window != null) {
            window.setGravity(Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            window.setBackgroundDrawableResource(android.R.color.transparent);
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            window.setDimAmount(0.6f);
        }

        dialog.show();
    }

    private String readChallengeHtml() {
        for (String path : new String[] { "challenge.html", "public/challenge.html" }) {
            try (InputStream in = getContext().getAssets().open(path)) {
                return new String(readStream(in), StandardCharsets.UTF_8);
            } catch (IOException ignored) {
                // try next path
            }
        }
        return null;
    }

    private static byte[] readStream(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private void onBridgeMessage(String json) {
        try {
            JSONObject obj = new JSONObject(json);
            if (!"monochrome-challenge".equals(obj.optString("type"))) {
                return;
            }
            String state = obj.optString("state");
            if ("done".equals(state)) {
                String token = obj.optString("token");
                if (token != null && !token.isEmpty()) {
                    finishWithToken(token);
                } else {
                    finishWithError("challenge error");
                }
            } else if ("error".equals(state)) {
                finishWithError("challenge error");
            }
        } catch (Exception e) {
            finishWithError("challenge error");
        }
    }

    private void finishWithToken(String token) {
        if (timeoutRunnable != null) {
            handler.removeCallbacks(timeoutRunnable);
        }
        PluginCall call = pendingCall;
        pendingCall = null;
        dismissDialog();
        if (call != null) {
            JSObject ret = new JSObject();
            ret.put("token", token);
            call.resolve(ret);
        }
    }

    private void finishWithError(String message) {
        if (timeoutRunnable != null) {
            handler.removeCallbacks(timeoutRunnable);
        }
        PluginCall call = pendingCall;
        pendingCall = null;
        dismissDialog();
        if (call != null) {
            call.reject(message);
        }
    }

    private void dismissDialog() {
        if (dialog != null) {
            dialog.dismiss();
            dialog = null;
        }
        if (challengeWebView != null) {
            challengeWebView.removeJavascriptInterface("PlaybackChallengeBridge");
            challengeWebView.destroy();
            challengeWebView = null;
        }
    }

    private void cleanup(boolean fromDismiss) {
        if (timeoutRunnable != null) {
            handler.removeCallbacks(timeoutRunnable);
        }
        if (fromDismiss && pendingCall != null) {
            PluginCall call = pendingCall;
            pendingCall = null;
            call.reject("challenge dismissed");
        }
        if (challengeWebView != null) {
            challengeWebView.removeJavascriptInterface("PlaybackChallengeBridge");
            challengeWebView.destroy();
            challengeWebView = null;
        }
        dialog = null;
    }

    private class ChallengeBridge {

        @JavascriptInterface
        public void postMessage(String json) {
            Activity activity = getActivity();
            if (activity == null) {
                onBridgeMessage(json);
                return;
            }
            activity.runOnUiThread(() -> onBridgeMessage(json));
        }
    }
}