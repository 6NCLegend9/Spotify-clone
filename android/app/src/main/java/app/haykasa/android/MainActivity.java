package app.haykasa.android;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.IBinder;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

@androidx.media3.common.util.UnstableApi
public final class MainActivity extends Activity {
    private FrameLayout content;
    private WebView web;
    private Object mediaAttachment = new Object();
    private PlayAppUpdater updater;
    private SideloadQaUpdater qaUpdater;
    private PlaybackService playback;
    private boolean bound;
    private boolean returningHome;
    private boolean playerUpdateRequired;
    private ValueCallback<Uri[]> fileResult;
    private final List<Runnable> waiting = new ArrayList<>();
    private final ServiceConnection connection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            playback = ((PlaybackService.LocalBinder)binder).service();
            for (Runnable r : new ArrayList<>(waiting)) r.run();
            waiting.clear();
        }
        @Override public void onServiceDisconnected(ComponentName name) { playback = null; waiting.clear(); }
    };
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        updater = new PlayAppUpdater(this);
        if (BuildConfig.SIDELOAD_UPDATES && !PlayAppUpdater.isPlayInstallation(this))
            qaUpdater = new SideloadQaUpdater(this, BuildConfig.QA_UPDATE_CHANNEL);
        if (qaUpdater != null && !BuildConfig.QA_UPDATE_CHANNEL && state == null) qaUpdater.check(true);
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBackOrFinish);
        getWindow().setStatusBarColor(0xff060d1b);
        getWindow().setNavigationBarColor(0xff060d1b);
        configureContentInsets();
        bound = bindService(new Intent(this, PlaybackService.class).setAction("app.haykasa.android.BIND"), connection, Context.BIND_AUTO_CREATE);
        createWebView();
        showWebsite();
    }
    private boolean visible, webShown, webPlaying;
    private ScriptHandler visibilityScript;
    private Boolean scriptHidden; // the value visibilityScript sets, so it is only replaced on a change
    private void nowPlaying(JSONObject now) {
        if (now.optBoolean("playing") && !webOnScreen()) {
            // The card shows what is heard: off screen the player is paused, whatever the page intends.
            try { now.put("playing", false); } catch (org.json.JSONException ignored) {}
            postWebVisibility();
        }
        setWebPlaying(now.optBoolean("playing"));
        Runnable run = () -> {
            // A report queued until the service binds may be stale: re-check visibility when it runs.
            if (!webOnScreen()) try { now.put("playing", false); } catch (org.json.JSONException ignored) {}
            playback.showWebNowPlaying(now, this::webCommand);
        };
        if (playback != null) run.run(); else if (waiting.size() < 20) waiting.add(run);
    }
    private final BroadcastReceiver becomingNoisy = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { webCommand("pause"); } // headphones unplugged
    };
    // An incoming or ongoing call pauses the music. Audio focus is left to the WebView: a second focus
    // holder in this app could take focus from the WebView's own player and pause it.
    private Object callModeListener; // OnModeChangedListener (Android 12+) or PhoneStateListener (older)
    /** Keep-screen-on, headphone unplug and call pause all follow the website's player. */
    @SuppressWarnings("deprecation") // PhoneStateListener is the call-state API before Android 12
    private void setWebPlaying(boolean playing) {
        if (playing == webPlaying) return;
        webPlaying = playing;
        AudioManager audio = (AudioManager)getSystemService(Context.AUDIO_SERVICE);
        if (playing) {
            // YouTube's player must stay on screen to play, so the screen stays on while a song plays.
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            IntentFilter noisy = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(becomingNoisy, noisy, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(becomingNoisy, noisy);
            if (audio != null && Build.VERSION.SDK_INT >= 31) {
                AudioManager.OnModeChangedListener listener = mode -> {
                    if (mode == AudioManager.MODE_RINGTONE || mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION) webCommand("pause");
                };
                audio.addOnModeChangedListener(getMainExecutor(), listener);
                callModeListener = listener;
            } else if (Build.VERSION.SDK_INT < 31) {
                // Before Android 12, call state needs no permission (only the caller's number would).
                android.telephony.TelephonyManager phone = (android.telephony.TelephonyManager)getSystemService(Context.TELEPHONY_SERVICE);
                android.telephony.PhoneStateListener listener = new android.telephony.PhoneStateListener() {
                    @Override public void onCallStateChanged(int state, String number) {
                        if (state != android.telephony.TelephonyManager.CALL_STATE_IDLE) webCommand("pause");
                    }
                };
                if (phone != null) {
                    phone.listen(listener, android.telephony.PhoneStateListener.LISTEN_CALL_STATE);
                    callModeListener = listener;
                }
            }
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            unregisterReceiver(becomingNoisy);
            if (audio != null && Build.VERSION.SDK_INT >= 31 && callModeListener != null)
                audio.removeOnModeChangedListener((AudioManager.OnModeChangedListener)callModeListener);
            else if (Build.VERSION.SDK_INT < 31 && callModeListener != null) {
                android.telephony.TelephonyManager phone = (android.telephony.TelephonyManager)getSystemService(Context.TELEPHONY_SERVICE);
                if (phone != null) phone.listen((android.telephony.PhoneStateListener)callModeListener, android.telephony.PhoneStateListener.LISTEN_NONE);
            }
            callModeListener = null;
        }
    }
    /** True only while the website itself is what the user sees. */
    private boolean webOnScreen() { return visible && web != null && webShown; }
    /** Tells the page whether it may play: YouTube's player may only play while it is shown. Kept on window for late listeners. */
    private void syncWebVisibility() {
        postWebVisibility();
        if (webOnScreen() || !webPlaying) return;
        // Don't wait for the page's next report (it may never come): the card and screen stop now.
        setWebPlaying(false);
        if (playback != null) playback.pauseWebNowPlaying();
    }
    private void postWebVisibility() {
        if (web == null) return;
        boolean hidden = !webOnScreen();
        String flag = "window.__heykasaAndroidHidden=" + hidden + ";";
        // Also set at document start, so a page loading off screen never starts visible.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) && !Boolean.valueOf(hidden).equals(scriptHidden)) {
            if (visibilityScript != null) visibilityScript.remove();
            visibilityScript = WebViewCompat.addDocumentStartJavaScript(web, flag, Collections.singleton(MediaPolicy.ORIGIN));
            scriptHidden = hidden;
        }
        web.evaluateJavascript(flag + "window.dispatchEvent(new CustomEvent('heykasa:android-visibility',{detail:{hidden:" + hidden + "}}))", null);
    }
    /** A media-card button: "play", "pause", "skip" or "prev". Only Pause works while the site is off screen. */
    private void webCommand(String name) {
        runOnUiThread(() -> {
            if (web == null || (!"pause".equals(name) && !webOnScreen())) return;
            String event = "play".equals(name) || "pause".equals(name)
                ? "new CustomEvent('heykasa:desktop-play-pause',{detail:{playing:" + "play".equals(name) + "}})"
                : "new Event('heykasa:desktop-" + name + "')";
            web.evaluateJavascript("window.dispatchEvent(" + event + ")", null);
        });
    }
    @Override protected void onStart() {
        super.onStart();
        visible = true;
        syncWebVisibility();
    }
    @Override public void onResume() {
        super.onResume();
        if (qaUpdater != null) qaUpdater.resumePendingInstall();
        if (updater != null) updater.checkForUpdates();
    }
    @Override public void onPause() {
        if (updater != null) updater.onPause();
        super.onPause();
    }
    @Override protected void onStop() {
        visible = false;
        syncWebVisibility();
        super.onStop();
    }
    private String installedVersion() {
        try {
            String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            if (version != null && !version.isEmpty()) return version;
        } catch (PackageManager.NameNotFoundException ignored) { /* Fall back if package metadata is unavailable. */ }
        return "unknown";
    }
    private void qaWebLog(String message) {
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            android.util.Log.d("HayKasaWebQA", message);
        }
    }
    private void configureContentInsets() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attributes);
        }
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        content = new FrameLayout(this);
        content.setBackgroundColor(0xff060d1b);
        content.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            }
            int left = insets.getSystemWindowInsetLeft(), top = insets.getSystemWindowInsetTop();
            int right = insets.getSystemWindowInsetRight(), bottom = insets.getSystemWindowInsetBottom();
            if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
                android.view.DisplayCutout cutout = insets.getDisplayCutout();
                left = Math.max(left, cutout.getSafeInsetLeft()); top = Math.max(top, cutout.getSafeInsetTop());
                right = Math.max(right, cutout.getSafeInsetRight()); bottom = Math.max(bottom, cutout.getSafeInsetBottom());
            }
            view.setPadding(left, top, right, bottom);
            WindowInsets consumed = insets.consumeSystemWindowInsets().consumeStableInsets();
            return Build.VERSION.SDK_INT >= 28 ? consumed.consumeDisplayCutout() : consumed;
        });
        setContentView(content);
        if (Build.VERSION.SDK_INT >= 30) {
            // setContentView creates the decor required by PhoneWindow's controller.
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) controller.setSystemBarsAppearance(0,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
        content.requestApplyInsets();
    }
    private void showContent(View view) {
        content.removeAllViews();
        content.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webShown = view == web;
        syncWebVisibility();
        // Only QA builds get the floating button; it covers the site's header. Website builds check quietly at start.
        if (qaUpdater != null && BuildConfig.QA_UPDATE_CHANNEL) {
            Button qa = new Button(this);
            qa.setText(BuildConfig.QA_UPDATE_CHANNEL ? R.string.qa_update_button : R.string.update_check_button);
            qa.setContentDescription(getString(BuildConfig.QA_UPDATE_CHANNEL ? R.string.qa_update_description : R.string.update_check_description));
            qa.setOnClickListener(clicked -> qaUpdater.check());
            FrameLayout.LayoutParams placement = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.TOP | android.view.Gravity.END);
            placement.setMargins(0, 8, 8, 0);
            content.addView(qa, placement);
        }
        content.requestApplyInsets();
    }
    private void createWebView() {
        web = new WebView(this);
        web.setBackgroundColor(0xff060d1b);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // The trusted renderer owns play/pause intent. Its async iframe commands
        // must not require a second gesture inside YouTube for every track.
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " HayKasaAndroid/" + installedVersion());
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                qaWebLog("console level=" + message.messageLevel().name()
                    + " category=" + WebDiagnostics.consoleCategory(message.message())
                    + " source=" + WebDiagnostics.sourceCategory(message.sourceId())
                    + " line=" + Math.max(0, message.lineNumber()));
                return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (view != web || !MediaPolicy.isWebsite(view.getUrl())) return false;
                if (fileResult != null) fileResult.onReceiveValue(null);
                fileResult = result;
                Intent chooser = params.createIntent();
                // Your files: the page asks for several audio files; the stock intent only offers one.
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) chooser.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(chooser, 8); }
                catch (Exception ignored) { fileResult.onReceiveValue(null); fileResult = null; }
                return true;
            }
        });
        // Share-card images and the data export arrive as data: links; save them to Downloads.
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (!MediaPolicy.isWebsite(web.getUrl())) return;
            Context app = getApplicationContext();
            // Decoding and writing a large export would freeze the screen: save on a worker thread.
            new Thread(() -> {
                boolean saved = DataUrlDownload.save(app, url);
                runOnUiThread(() -> Toast.makeText(app, saved ? "Saved to Downloads" : Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                    ? "Saving files needs Android 10 or newer" : "This file couldn't be saved", Toast.LENGTH_SHORT).show());
            }, "data-download").start();
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (view == web) retireMediaAttachment();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (view != web) return true;
                if (!request.isForMainFrame()) return false;
                return handleNavigation(view, request.getUrl().toString());
            }
            @SuppressWarnings("deprecation")
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(view, url);
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (view == web) syncWebVisibility();
                if (view == web && returningHome && MediaPolicy.isWebsite(url) && "/".equals(Uri.parse(url).getPath())) {
                    web.clearHistory(); returningHome = false;
                }
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                qaWebLog("network code=" + error.getErrorCode() + " source=" + WebDiagnostics.sourceCategory(request.getUrl().toString()) + " mainFrame=" + request.isForMainFrame());
                if (view == web && request.isForMainFrame()) showError(R.string.error_connection);
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                qaWebLog("http status=" + response.getStatusCode() + " source=" + WebDiagnostics.sourceCategory(request.getUrl().toString()) + " mainFrame=" + request.isForMainFrame());
                if (view == web && request.isForMainFrame() && MediaPolicy.isWebsite(request.getUrl().toString())
                    && response.getStatusCode() >= 500) showError(R.string.error_website);
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (view != web) return true;
                // A renderer exit is recoverable. Android's default callback
                // terminates the host, and a dead WebView cannot be reloaded.
                waiting.clear();
                returningHome = false;
                if (fileResult != null) { fileResult.onReceiveValue(null); fileResult = null; }
                if (playback != null) playback.releaseAll();
                discardWebView();
                showError(R.string.error_renderer);
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "HayKasaAndroidMedia", Collections.singleton(MediaPolicy.ORIGIN),
                (view, message, origin, isMainFrame, reply) -> {
                    if (view != web || !isMainFrame || !MediaPolicy.ORIGIN.equals(origin.toString()) || message.getData() == null || message.getData().length() > 65536) return;
                    try {
                        JSONObject command = new JSONObject(message.getData());
                        if ("nowPlaying".equals(command.optString("action"))) { nowPlaying(command); return; }
                        if (message.getData().length() > 12288 && !"configureQueue".equals(command.optString("action"))) return;
                        Object attachment = mediaAttachment;
                        Runnable run = () -> {
                            if (playback == null || view != web || attachment != mediaAttachment || playerUpdateRequired) return;
                            try {
                                boolean needsUpdate = playback.command(command, json -> runOnUiThread(() -> { if (view != web || attachment != mediaAttachment) return; try { reply.postMessage(json); } catch (Exception ignored) {} }), attachment);
                                if (needsUpdate && view == web && attachment == mediaAttachment) {
                                    // Keep native output/OS controls intact; old JS cannot supply this UI.
                                    playerUpdateRequired = true;
                                    showError(R.string.error_player_update, R.string.reload_player);
                                }
                            } catch (Exception ignored) {
                                if (command.has("transport") || command.optString("action").startsWith("transport")) return;
                                try { reply.postMessage(new JSONObject().put("id", command.optString("id")).put("event", "error").toString()); }
                                catch (Exception closed) { /* A closed WebView has no recipient. */ }
                            }
                        };
                        if (playback != null) run.run(); else if (waiting.size() < 20) waiting.add(run);
                    } catch (Exception ignored) { /* Reject malformed bridge messages. */ }
                });
        }
    }
    private boolean handleNavigation(WebView view, String url) {
        if (view != web) return true;
        if (MediaPolicy.isWebsite(url)) return false;
        Uri target = Uri.parse(url);
        if ("mailto".equals(target.getScheme())) {
            try { startActivity(new Intent(Intent.ACTION_SENDTO, target)); }
            catch (ActivityNotFoundException | SecurityException unavailable) {
                Toast.makeText(this, R.string.error_no_email, Toast.LENGTH_LONG).show();
            }
            return true;
        }
        if ("https".equals(target.getScheme()) || "http".equals(target.getScheme())) {
            try { startActivity(new Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE)); }
            catch (Exception ignored) { showError(R.string.error_no_browser); }
        }
        return true;
    }
    private void discardWebView() {
        retireMediaAttachment();
        WebView previous = web;
        web = null;
        visibilityScript = null;
        scriptHidden = null;
        if (previous == null) return;
        if (previous.getParent() instanceof ViewGroup) ((ViewGroup)previous.getParent()).removeView(previous);
        previous.destroy();
    }
    private void retireMediaAttachment() {
        nowPlaying(new JSONObject()); // a new page (or none) reports its own track
        if (playback != null) playback.detachAttachment(mediaAttachment);
        mediaAttachment = new Object();
        playerUpdateRequired = false;
        waiting.clear();
    }
    private void showWebsite() {
        // The player may only run while shown; without document-start scripts a page loading off screen
        // can't be told it is hidden in time, so ask for a WebView update instead (WebView from about 2021).
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            showError(R.string.error_webview_update, R.string.webview_update, v -> openWebViewUpdate());
            return;
        }
        if (web == null) createWebView();
        // Size the WebView itself to the safe area. WebView padding does not
        // shrink CSS viewport units or fixed-position controls on Android 15+.
        showContent(web);
        web.loadUrl(MediaPolicy.ORIGIN + "/?utm_source=android");
    }
    private void showError(int message) {
        showError(message, R.string.try_again);
    }
    private void openWebViewUpdate() {
        Uri store = Uri.parse("market://details?id=com.google.android.webview");
        try { startActivity(new Intent(Intent.ACTION_VIEW, store)); }
        catch (ActivityNotFoundException noStore) {
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview"))); }
            catch (ActivityNotFoundException ignored) { Toast.makeText(this, R.string.error_no_browser, Toast.LENGTH_LONG).show(); }
        }
    }
    private void showError(int message, int action) {
        showError(message, action, v -> showWebsite());
    }
    private void showError(int message, int action, View.OnClickListener onAction) {
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL); box.setPadding(32, 48, 32, 32); box.setBackgroundColor(0xff060d1b);
        TextView text = new TextView(this); text.setText(message); text.setTextColor(0xfff1f5ff); text.setTextSize(18); box.addView(text);
        Button retry = new Button(this); retry.setId(android.R.id.button1); retry.setText(action); retry.setOnClickListener(onAction); box.addView(retry);
        retry.setMinHeight((int)Math.ceil(48 * getResources().getDisplayMetrics().density));
        ScrollView scroll = new ScrollView(this); scroll.setFillViewport(true); scroll.addView(box);
        showContent(scroll);
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 8 && fileResult != null) {
            Uri[] selected = WebChromeClient.FileChooserParams.parseResult(result, data);
            if (selected != null) {
                for (Uri uri : selected) if (!"content".equals(uri.getScheme())) { selected = null; break; }
            }
            fileResult.onReceiveValue(selected); fileResult = null;
        }
    }
    private void goBackOrFinish() {
        if (playerUpdateRequired) { moveTaskToBack(true); return; }
        if (web == null) { finish(); return; }
        // A recoverable native error hides this live WebView. Back must make
        // the retained page visible before navigating or backgrounding it.
        if (web.getParent() == null) showContent(web);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsets insets = web.getRootWindowInsets();
            if (insets != null && insets.isVisible(WindowInsets.Type.ime())) {
                ((InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(web.getWindowToken(), 0);
                web.clearFocus();
                return;
            }
        }
        if (web.canGoBack()) { web.goBack(); return; }
        // Client-side route replacement can leave no native WebView history.
        String url = web.getUrl();
        if (MediaPolicy.isWebsite(url) && !"/".equals(Uri.parse(url).getPath())) {
            // A full document load would abandon the current audio bridge.
            // Deployed clients without the handler retain the navigation fallback.
            WebView navigating = web;
            navigating.evaluateJavascript("!window.dispatchEvent(new Event('haykasa:navigate-home', {cancelable:true}))", handled -> {
                if (navigating != web || "true".equals(handled) || isFinishing() || isDestroyed()) return;
                String current = web.getUrl();
                if (MediaPolicy.isWebsite(current) && !"/".equals(Uri.parse(current).getPath())) {
                    returningHome = true;
                    web.loadUrl(MediaPolicy.ORIGIN + "/");
                }
            });
            return;
        }
        // Root Back should leave the launcher task in the background, preserving
        // the WebView's connection to any native audio that is still playing.
        moveTaskToBack(true);
    }
    // API 33+ uses the registered native dispatcher; this fallback serves API 23–32.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() { goBackOrFinish(); }
    @Override public void onDestroy() {
        setWebPlaying(false);
        if (updater != null) updater.close();
        waiting.clear();
        if (fileResult != null) { fileResult.onReceiveValue(null); fileResult = null; }
        if (playback != null) playback.detachSinks();
        if (bound) unbindService(connection);
        if (web != null) web.stopLoading();
        discardWebView(); super.onDestroy();
    }
}
