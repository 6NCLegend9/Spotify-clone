package app.haykasa.android;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.ServiceTestRule;
import androidx.media3.datasource.ByteArrayDataSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.lang.reflect.Field;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import static org.junit.Assert.*;

@androidx.test.filters.SdkSuppress(minSdkVersion = 33)
@RunWith(AndroidJUnit4.class)
@androidx.media3.common.util.UnstableApi
public class AndroidPlaybackTest {
    @Rule public final ServiceTestRule serviceRule = new ServiceTestRule();
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private PlaybackService bind() throws Exception {
        IBinder binder = serviceRule.bindService(new Intent(context, PlaybackService.class).setAction("app.haykasa.android.BIND"));
        return ((PlaybackService.LocalBinder)binder).service();
    }
    private OrderedTransport.Snapshot transportSnapshot(PlaybackService service) throws Exception {
        Field bridge = PlaybackService.class.getDeclaredField("ordered"); bridge.setAccessible(true);
        Field active = PlaybackService.class.getDeclaredField("activeId"); active.setAccessible(true);
        AtomicReference<OrderedTransport.Snapshot> snapshot = new AtomicReference<>();
        main(() -> {
            try { snapshot.set(((OrderedMediaBridge)bridge.get(service)).owner((String)active.get(service)).snapshot()); }
            catch (IllegalAccessException error) { throw new AssertionError(error); }
        });
        return snapshot.get();
    }
    private void main(Runnable r) { InstrumentationRegistry.getInstrumentation().runOnMainSync(r); }
    private void waitActivityStage(MainActivity activity, androidx.test.runner.lifecycle.Stage expected, String message) throws Exception {
        AtomicReference<androidx.test.runner.lifecycle.Stage> observed = new AtomicReference<>();
        for (int attempt = 0; attempt < 50; attempt++) {
            main(() -> observed.set(androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance().getLifecycleStageOf(activity)));
            if (observed.get() == expected) return;
            Thread.sleep(100);
        }
        assertEquals(message, expected, observed.get());
    }
    private String js(WebView web, String code) throws Exception {
        CountDownLatch done = new CountDownLatch(1); AtomicReference<String> result = new AtomicReference<>();
        main(() -> web.evaluateJavascript(code, value -> { result.set(value); done.countDown(); }));
        assertTrue("WebView JavaScript reply", done.await(10, TimeUnit.SECONDS)); return result.get();
    }
    private void waitJs(WebView web, String code) throws Exception {
        for (int i = 0; i < 100; i++) { if ("true".equals(js(web, code))) return; Thread.sleep(200); }
        fail("Condition did not become true: " + code + "; state=" + js(web, "JSON.stringify(window.qaSample?.())")
            + "; nativeFrames=" + js(web, "JSON.stringify(window.qaNativeFrames || [])"));
    }
    private static void shell(String command) throws Exception {
        try (java.io.InputStream in = new android.os.ParcelFileDescriptor.AutoCloseInputStream(InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand(command))) {
            byte[] buffer = new byte[1024]; while (in.read(buffer) != -1) { /* Consume command completion. */ }
        }
    }
    static void screenshot(String name) throws Exception {
        if (!name.matches("[a-z0-9-]+")) throw new IllegalArgumentException("Invalid screenshot name");
        InstrumentationRegistry.getInstrumentation().waitForIdleSync();
        Thread.sleep(500); // Allow the committed WebView frame to reach the emulator display.
        shell("mkdir -p /sdcard/Download/haykasa-emulator-qa");
        String filename = "/sdcard/Download/haykasa-emulator-qa/" + name + ".png";
        shell("screencap -p " + filename);
        try (java.io.InputStream file = new android.os.ParcelFileDescriptor.AutoCloseInputStream(InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand("cat " + filename))) {
            byte[] bytes = file.readAllBytes();
            assertTrue("Screenshot must contain actual PNG bytes: " + name, bytes.length > 1024);
            assertArrayEquals("Screenshot must have the PNG signature: " + name,
                new byte[]{(byte)137, 80, 78, 71, 13, 10, 26, 10}, java.util.Arrays.copyOf(bytes, 8));
        }
    }
    private org.json.JSONObject liveSample(WebView web) throws Exception {
        Object encoded = new org.json.JSONTokener(js(web, "(()=>{try{return JSON.stringify(window.qaLivePlayback?.snapshot() || {probeStatus:'missing',documentState:document.readyState,routeCategory:location.pathname.startsWith('/search')?'search':'other'})}catch{return JSON.stringify({probeStatus:'snapshot_exception'})}})()")).nextValue();
        return new org.json.JSONObject(String.valueOf(encoded));
    }
    private void evidence(String name, org.json.JSONObject value) throws Exception {
        if (!name.matches("[a-z0-9-]+")) throw new IllegalArgumentException("Invalid evidence name");
        shell("mkdir -p /sdcard/Download/haykasa-emulator-qa");
        String expected = value.toString(2);
        String encoded = android.util.Base64.encodeToString(expected.getBytes(java.nio.charset.StandardCharsets.UTF_8), android.util.Base64.NO_WRAP);
        String filename = "/sdcard/Download/haykasa-emulator-qa/" + name + ".json";
        // UiAutomation executes a command directly; it does not interpret pipes
        // or redirects. Send only the trusted script/base64 data to sh's stdin.
        android.os.ParcelFileDescriptor[] descriptors = InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommandRw("sh");
        try (java.io.OutputStream input = new android.os.ParcelFileDescriptor.AutoCloseOutputStream(descriptors[1])) {
            input.write(("echo " + encoded + " | base64 -d > " + filename + "\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        try (java.io.InputStream output = new android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptors[0])) {
            while (output.read() != -1) { /* Wait for the script to finish. */ }
        }
        try (java.io.InputStream file = new android.os.ParcelFileDescriptor.AutoCloseInputStream(InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand("cat " + filename))) {
            assertEquals("Playback evidence must exist in the collected JSON artifact", expected,
                new String(file.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
        }
    }
    private void tap(WebView web, String selector) throws Exception {
        String quoted = org.json.JSONObject.quote(selector);
        js(web, "document.querySelector(" + quoted + ")?.scrollIntoView({block:'center'})");
        org.json.JSONArray point = new org.json.JSONArray(js(web, "(()=>{const node=[...document.querySelectorAll(" + quoted + ")].find(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0});const r=node.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,innerWidth]})()"));
        AtomicReference<int[]> geometry = new AtomicReference<>();
        main(() -> { int[] location = new int[2]; web.getLocationOnScreen(location); geometry.set(new int[]{location[0], location[1], web.getWidth()}); });
        double scale = geometry.get()[2] / point.getDouble(2);
        shell("input tap " + Math.round(geometry.get()[0] + point.getDouble(0) * scale) + " " + Math.round(geometry.get()[1] + point.getDouble(1) * scale));
    }
    private boolean verifiedPlayback(org.json.JSONObject sample) throws org.json.JSONException {
        org.json.JSONObject youtube = sample.optJSONObject("youtube");
        if (sample.optBoolean("activeIframeMatched") && youtube != null && youtube.optInt("state", -1) == 1
            && youtube.optDouble("position", 0) > 2 && youtube.has("muted") && !youtube.isNull("muted")
            && !youtube.optBoolean("muted", true) && youtube.optDouble("volume", 0) > 0) return true;
        org.json.JSONArray media = sample.optJSONArray("media");
        if (media != null) for (int i = 0; i < media.length(); i++) {
            org.json.JSONObject audio = media.getJSONObject(i);
            if (audio.optBoolean("native") && !audio.optBoolean("paused", true) && !audio.optBoolean("muted", true)
                && audio.optDouble("volume", 0) > 0 && audio.optDouble("position", 0) > 2) return true;
        }
        return false;
    }
    private double outputPosition(org.json.JSONObject sample) throws org.json.JSONException {
        org.json.JSONObject youtube = sample.optJSONObject("youtube");
        if (youtube != null && youtube.optInt("state", -1) == 1) return youtube.optDouble("position", 0);
        org.json.JSONArray media = sample.optJSONArray("media");
        if (media != null) for (int i = 0; i < media.length(); i++) {
            org.json.JSONObject audio = media.getJSONObject(i);
            if (audio.optBoolean("native") && !audio.optBoolean("paused", true)) return audio.optDouble("position", 0);
        }
        return 0;
    }
    private void verifyLiveManualSkip(WebView web, org.json.JSONObject report) throws Exception {
        org.json.JSONObject skip = new org.json.JSONObject();
        report.put("manualSkipVerified", false);
        report.put("manualSkip", skip);
        skip.put("outcome", "attempting_next_song");
        // Different recordings/occurrences can have the same displayed title.
        // Compare identity inside the disposable page; export only the boolean.
        boolean occurrenceIdentity = "true".equals(js(web, "!!document.querySelector('[data-testid=\"player-dock\"]')?.getAttribute('data-playback-entry-id')"));
        assertTrue("The current-build dock must expose its actual selected occurrence", !QaCurrentWeb.enabled() || occurrenceIdentity);
        skip.put("selectionIdentityBasis", occurrenceIdentity ? "queue_occurrence" : "legacy_display_label");
        js(web, "(()=>{const selection=()=>document.querySelector('[data-testid=\"player-dock\"]')?.getAttribute('data-playback-entry-id')||document.querySelector('[data-testid=\"player-dock\"] [aria-label^=\"Expand player:\"]')?.getAttribute('aria-label')||'';const initial=selection();const oldFeedback=document.querySelector('[data-testid=\"playback-feedback\"], .yt-dock-feedback');const state={selectedChanged:false,feedbackNodeChanged:false,feedbackCleared:false};const observe=()=>{state.selectedChanged=!!selection()&&selection()!==initial;const feedback=qaLivePlayback.snapshot().ui.feedbackVisible;const node=document.querySelector('[data-testid=\"playback-feedback\"], .yt-dock-feedback');if(!feedback)state.feedbackCleared=true;state.feedbackNodeChanged=state.selectedChanged&&feedback&&node!==oldFeedback};const observer=new MutationObserver(observe);observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true});window.__qaManualSkip={state,observe,cleanup:()=>observer.disconnect()};observe()})()");
        long started = android.os.SystemClock.elapsedRealtime();
        org.json.JSONObject sample = new org.json.JSONObject();
        try {
            evidence("live-playback", report);
            assertEquals("Each Next probe starts with no previous iframe evidence", "true", js(web, "(()=>{qaLivePlayback.resetAttempt();const s=qaLivePlayback.snapshot();return s.providerErrors.length===0&&!s.activeIframeMatched})()"));
            tap(web, "[data-testid='player-dock'] button[aria-label='Next song']");
            boolean changed = false;
            for (int i = 0; i < 40; i++) {
                if ("true".equals(js(web, "(()=>{__qaManualSkip.observe();return __qaManualSkip.state.selectedChanged})()"))) { changed = true; break; }
                Thread.sleep(500);
            }
            skip.put("selectedSongChanged", changed);
            skip.put("selectionElapsedMs", android.os.SystemClock.elapsedRealtime() - started);
            if (!changed) {
                skip.put("outcome", "selection_did_not_advance");
                skip.put("sample", liveSample(web));
                evidence("live-playback", report);
                screenshot("live-manual-skip-result");
                fail("The real dock Next tap did not select a different song within 20 seconds; see live-playback.json");
            }
            boolean played = false, handledFailure = false;
            long advancedAt = android.os.SystemClock.elapsedRealtime(), candidateAt = 0;
            double candidatePosition = 0;
            org.json.JSONObject freshness = new org.json.JSONObject();
            for (int i = 0; i < 40; i++) {
                sample = liveSample(web);
                if (sample.optInt("schemaVersion") != 1 || sample.optJSONObject("ui") == null) {
                    skip.put("outcome", "playback_probe_lost_after_skip");
                    skip.put("sample", sample);
                    evidence("live-playback", report);
                    screenshot("live-manual-skip-result");
                    fail("The playback probe lost its document/schema after a real Next tap");
                }
                freshness = new org.json.JSONObject(String.valueOf(new org.json.JSONTokener(js(web, "JSON.stringify(__qaManualSkip.state)")).nextValue()));
                long now = android.os.SystemClock.elapsedRealtime();
                if (verifiedPlayback(sample)) {
                    if (candidateAt == 0) { candidateAt = now; candidatePosition = outputPosition(sample); }
                    if (now - candidateAt >= 1000 && outputPosition(sample) > candidatePosition + .3) { played = true; break; }
                } else candidateAt = 0;
                org.json.JSONObject ui = sample.getJSONObject("ui");
                boolean freshFailure = freshness.optBoolean("feedbackNodeChanged");
                if (freshFailure && now - advancedAt >= 2000 && !ui.optBoolean("pauseVisible") && ui.optBoolean("feedbackVisible")) { handledFailure = true; break; }
                Thread.sleep(500);
            }
            skip.put("outcome", played ? "next_song_playback_progress_with_nonzero_output_settings"
                : handledFailure ? "next_song_provider_failure_visible_and_paused" : "next_song_not_settled");
            skip.put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
            skip.put("freshAttempt", freshness);
            skip.put("sample", sample);
            report.put("manualSkipVerified", played || handledFailure);
            evidence("live-playback", report);
            screenshot("live-manual-skip-result");
            assertTrue("A manually selected next song must either progress or stop with fresh visible failure feedback, never the previous song's stale error; see live-playback.json", played || handledFailure);
            if (!played) {
                assertFalse("Next must not leave false Pause controls after provider rejection", sample.getJSONObject("ui").optBoolean("pauseVisible"));
                assertTrue("Next provider failure must remain visible", sample.getJSONObject("ui").optBoolean("feedbackVisible"));
            }
        } finally {
            skip.put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
            evidence("live-playback", report);
            js(web, "window.__qaManualSkip?.cleanup();delete window.__qaManualSkip");
        }
    }
    private boolean keyboardVisible(WebView web) {
        AtomicReference<Boolean> visible = new AtomicReference<>(false);
        main(() -> { android.view.WindowInsets insets = web.getRootWindowInsets(); visible.set(insets != null && insets.isVisible(android.view.WindowInsets.Type.ime())); });
        return visible.get();
    }
    private byte[] tone() {
        int rate = 8000, samples = rate * 120;
        ByteBuffer b = ByteBuffer.allocate(44 + samples * 2).order(ByteOrder.LITTLE_ENDIAN);
        b.put(new byte[]{82,73,70,70}).putInt(36+samples*2).put(new byte[]{87,65,86,69,102,109,116,32}).putInt(16).putShort((short)1).putShort((short)1).putInt(rate).putInt(rate*2).putShort((short)2).putShort((short)16).put(new byte[]{100,97,116,97}).putInt(samples*2);
        for (int i=0;i<samples;i++) b.putShort((short)(1200*Math.sin(2*Math.PI*440*i/rate)));
        return b.array();
    }
    @Test public void appControlledTrackChangesDoNotRequireAnIframeTap() throws Exception {
        AtomicReference<WebView> ref = new AtomicReference<>();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(instance); ref.set(web); web.stopLoading(); web.getSettings().setBlockNetworkLoads(true);
                    String source = "data:audio/wav;base64," + android.util.Base64.encodeToString(tone(), android.util.Base64.NO_WRAP);
                    String fixture = "<div id='media'></div><script>window.qaTrack=0;window.qaSample=()=>({track:qaTrack,error:window.qaError});window.qaNext=()=>{const old=document.querySelector('audio');if(old)old.pause();const audio=document.createElement('audio');audio.src=" + org.json.JSONObject.quote(source) + ";document.getElementById('media').replaceChildren(audio);setTimeout(()=>audio.play().then(()=>{qaTrack++;},e=>{window.qaError=e.name;}),0);};</script>";
                    web.loadDataWithBaseURL(MediaPolicy.ORIGIN, fixture, "text/html", "UTF-8", null);
                } catch (Exception error) { throw new RuntimeException(error); }
            });
            WebView web = ref.get(); waitJs(web, "typeof qaNext === 'function'");
            js(web, "qaNext()"); waitJs(web, "qaTrack === 1 || !!window.qaError");
            assertEquals("App playback must not require a separate tap inside the media iframe", "true", js(web, "qaTrack === 1 && !window.qaError"));
            js(web, "qaNext()"); waitJs(web, "qaTrack === 2 || !!window.qaError");
            assertEquals("An asynchronous next track must start without another iframe gesture", "true", js(web, "qaTrack === 2 && !window.qaError"));
        }
    }
    @Test public void rendererExitIsHandledAndRetryRecreatesTheWebView() throws Exception {
        AtomicReference<WebView> original = new AtomicReference<>();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(instance); original.set(web);
                    boolean handled = web.getWebViewClient().onRenderProcessGone(web, new android.webkit.RenderProcessGoneDetail() {
                        @Override public boolean didCrash() { return true; }
                        @Override public int rendererPriorityAtExit() { return android.webkit.WebView.RENDERER_PRIORITY_BOUND; }
                    });
                    assertTrue("Renderer exit must not escalate into a host app crash", handled);
                    android.widget.Button retry = instance.findViewById(android.R.id.button1);
                    assertNotNull("Renderer failure offers a native Retry button", retry);
                    assertTrue("Retry is visible after renderer failure", retry.isShown());
                    retry.performClick();
                    WebView replacement = (WebView)field.get(instance);
                    assertNotNull(replacement); assertNotSame("Retry must never reuse a dead WebView", original.get(), replacement);
                    assertTrue("Retry opens the trusted website", MediaPolicy.isWebsite(replacement.getUrl()));
                } catch (ReflectiveOperationException error) { throw new RuntimeException(error); }
            });
        }
    }
    // Both launch and recovery create a WebView and start loading before a
    // test can attach its client. Replay that exact URL through the CI build.
    private void waitForWebsite(WebView web) throws Exception {
        if (QaCurrentWeb.enabled()) {
            AtomicReference<String> destination = new AtomicReference<>();
            for (int i = 0; i < 100 && destination.get() == null; i++) {
                main(() -> {
                    String url = web.getUrl();
                    if (url != null && !"about:blank".equals(url)) destination.set(url);
                });
                if (destination.get() == null) Thread.sleep(100);
            }
            assertNotNull("Activity must initiate navigation", destination.get());
            assertTrue("Activity must load HeyKasa", MediaPolicy.isWebsite(destination.get()));
            assertEquals("/", android.net.Uri.parse(destination.get()).getPath());
            int before = QaCurrentWeb.mainDocumentCount();
            main(() -> {
                web.stopLoading();
                web.clearCache(true);
                QaCurrentWeb.install(web);
                web.loadUrl(destination.get());
            });
            for (int i = 0; i < 100 && QaCurrentWeb.mainDocumentCount() <= before; i++) Thread.sleep(100);
            assertTrue("Website must come from this runner build", QaCurrentWeb.mainDocumentCount() > before);
        }
        waitJs(web, "!!document.querySelector('.app-tabbar a[href=\"/search\"]')");
    }
    @Test public void actualRendererCrashKeepsTheAppAliveAndCanRecover() throws Exception {
        AtomicReference<WebView> original = new AtomicReference<>(), replacement = new AtomicReference<>();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(instance); original.set(web);
                    web.loadUrl("chrome://crash"); // Deliberately kill this disposable test renderer.
                } catch (ReflectiveOperationException error) { throw new RuntimeException(error); }
            });
            for (int i = 0; i < 100 && replacement.get() == null; i++) {
                activity.onActivity(instance -> {
                    android.widget.Button retry = instance.findViewById(android.R.id.button1);
                    try {
                        Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                        if (field.get(instance) == null && retry != null && retry.isShown()) {
                            retry.performClick();
                            replacement.set((WebView)field.get(instance));
                        }
                    } catch (ReflectiveOperationException error) { throw new RuntimeException(error); }
                });
                if (replacement.get() == null) Thread.sleep(100);
            }
            assertNotNull("The app survives renderer death and offers Retry", replacement.get());
            assertNotSame(original.get(), replacement.get());
            waitForWebsite(replacement.get());
            screenshot("renderer-crash-recovered");
        }
    }
    @Test public void guestWebsiteLaunchSearchAndAndroidBack() throws Exception {
        AtomicReference<WebView> ref = new AtomicReference<>();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try { Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true); ref.set((WebView)field.get(instance)); }
                catch (Exception e) { throw new RuntimeException(e); }
            });
            WebView web = ref.get();
            try { waitForWebsite(web); }
            finally { screenshot("website-home-guest"); }
            waitJs(web, "!!document.querySelector('.home-header h1')");
            screenshot("website-home-ready");
            assertEquals("Mobile page has no horizontal overflow", "true", js(web, "document.documentElement.scrollWidth <= innerWidth + 2"));
            js(web, "document.querySelector('.app-tabbar a[href=\"/search\"]').click()");
            waitJs(web, "location.pathname === '/search'");
            waitJs(web, "!!document.querySelector('a[aria-label=\"Browse Top songs playlists\"]')");
            screenshot("website-search-guest");
            System.out.println("ANDROID_QA_NAVIGATION " + js(web, "JSON.stringify({path:location.pathname,history:history.length})"));
            main(() -> System.out.println("ANDROID_QA_NATIVE_BACK canGoBack=" + web.canGoBack() + " path=" + android.net.Uri.parse(web.getUrl()).getPath()));
            if (keyboardVisible(web)) {
                shell("input keyevent KEYCODE_BACK");
                for (int i = 0; i < 30 && keyboardVisible(web); i++) Thread.sleep(100);
                assertFalse("Back first dismisses the keyboard", keyboardVisible(web));
                assertEquals("Dismissing the keyboard keeps Search open", "true", js(web, "location.pathname === '/search'"));
            }
            shell("input keyevent KEYCODE_BACK"); waitJs(web, "location.pathname === '/'");
        }
    }
    private static android.webkit.WebResourceRequest navigationRequest(String url, boolean mainFrame) {
        return new android.webkit.WebResourceRequest() {
            @Override public android.net.Uri getUrl() { return android.net.Uri.parse(url); }
            @Override public boolean isForMainFrame() { return mainFrame; }
            @Override public boolean isRedirect() { return false; }
            @Override public boolean hasGesture() { return true; }
            @Override public String getMethod() { return "GET"; }
            @Override public java.util.Map<String, String> getRequestHeaders() { return java.util.Collections.emptyMap(); }
        };
    }
    @SuppressWarnings("deprecation")
    @Test public void bothNavigationCallbacksEnforceTheTrustedWebsiteBoundary() throws Exception {
        AtomicReference<Intent> external = new AtomicReference<>();
        android.app.Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        android.app.Instrumentation.ActivityMonitor monitor = new android.app.Instrumentation.ActivityMonitor() {
            @Override public android.app.Instrumentation.ActivityResult onStartActivity(Intent intent) {
                if (!Intent.ACTION_VIEW.equals(intent.getAction()) && !Intent.ACTION_SENDTO.equals(intent.getAction())) return null;
                external.set(new Intent(intent));
                if ("mailto:no-handler@example.invalid".equals(intent.getDataString())) {
                    throw new android.content.ActivityNotFoundException("No email handler in fixture");
                }
                return new android.app.Instrumentation.ActivityResult(android.app.Activity.RESULT_CANCELED, null);
            }
        };
        instrumentation.addMonitor(monitor);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(activity); web.stopLoading();
                    android.webkit.WebViewClient client = web.getWebViewClient();
                    // API 23 invokes the String overload, even on a current WebView.
                    assertFalse(client.shouldOverrideUrlLoading(web, MediaPolicy.ORIGIN + "/search"));
                    assertTrue(client.shouldOverrideUrlLoading(web, "https://example.invalid/android-navigation"));
                    assertEquals("https://example.invalid/android-navigation", external.get().getDataString());
                    assertTrue(external.get().hasCategory(Intent.CATEGORY_BROWSABLE));
                    external.set(null);
                    assertTrue(client.shouldOverrideUrlLoading(web, "mailto:contact@example.invalid"));
                    assertEquals("mailto:contact@example.invalid", external.get().getDataString());
                    assertEquals(Intent.ACTION_SENDTO, external.get().getAction());
                    external.set(null);
                    assertTrue(client.shouldOverrideUrlLoading(web, "mailto:no-handler@example.invalid"));
                    assertEquals("mailto:no-handler@example.invalid", external.get().getDataString());
                    assertTrue("Missing email app must preserve the current page", web.isShown());
                    assertNull("Missing email app must not replace the website", activity.findViewById(android.R.id.button1));
                    external.set(null);
                    for (String url : new String[]{"intent://blocked", "content://blocked/file", "file:///blocked", "javascript:alert(1)"}) {
                        assertTrue("API 23 must reject unsupported navigation: " + url, client.shouldOverrideUrlLoading(web, url));
                    }
                    assertNull("Unsupported schemes must not launch another app", external.get());
                    assertFalse(client.shouldOverrideUrlLoading(web, navigationRequest(MediaPolicy.ORIGIN + "/search", true)));
                    assertFalse("Modern subframes stay within WebView handling", client.shouldOverrideUrlLoading(web,
                        navigationRequest("https://example.invalid/subframe", false)));
                    assertNull(external.get());
                    assertTrue(client.shouldOverrideUrlLoading(web, navigationRequest("http://example.invalid/android-navigation", true)));
                    assertEquals("http://example.invalid/android-navigation", external.get().getDataString());
                    external.set(null);
                    assertTrue(client.shouldOverrideUrlLoading(web, navigationRequest("content://blocked/file", true)));
                    WebView retired = new WebView(activity);
                    try {
                        assertTrue(client.shouldOverrideUrlLoading(retired, MediaPolicy.ORIGIN + "/search"));
                        assertTrue(client.shouldOverrideUrlLoading(retired, navigationRequest(MediaPolicy.ORIGIN, false)));
                        assertTrue(client.shouldOverrideUrlLoading(retired, "https://example.invalid/retired"));
                    } finally { retired.destroy(); }
                    assertNull("A retired WebView cannot launch external navigation", external.get());
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
            });
        } finally { instrumentation.removeMonitor(monitor); }
    }
    @Test public void mainPageServerErrorOffersRetryWithoutMaskingSubresourceError() {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(activity); web.stopLoading();
                    android.webkit.WebViewClient client = web.getWebViewClient();
                    android.webkit.WebResourceResponse unavailable = new android.webkit.WebResourceResponse(
                        "text/html", "UTF-8", 503, "Service Unavailable", java.util.Map.of(),
                        new java.io.ByteArrayInputStream(new byte[0]));
                    client.onReceivedHttpError(web, navigationRequest(MediaPolicy.ORIGIN + "/style.css", false), unavailable);
                    assertTrue("A failed subresource must leave the page visible", web.isShown());
                    assertNull(activity.findViewById(android.R.id.button1));
                    client.onReceivedHttpError(web, navigationRequest(MediaPolicy.ORIGIN + "/", true), unavailable);
                    android.widget.Button retry = activity.findViewById(android.R.id.button1);
                    assertNotNull("A 503 main page offers native Retry", retry);
                    assertTrue(retry.isShown());
                    assertNull("The failed page is hidden until retry", web.getParent());
                    retry.performClick();
                    assertNotNull("Retry reattaches the WebView", web.getParent());
                    assertTrue(MediaPolicy.isWebsite(web.getUrl()));
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
            });
        }
    }
    @Test public void backFromNativeConnectionErrorShowsThePreviousWebsitePage() throws Exception {
        AtomicReference<WebView> ref = new AtomicReference<>();
        String first = MediaPolicy.ORIGIN + "/native-navigation-qa/first";
        String second = MediaPolicy.ORIGIN + "/native-navigation-qa/second";
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(activity); ref.set(web); web.stopLoading();
                    android.webkit.WebViewClient client = web.getWebViewClient();
                    web.setWebViewClient(new android.webkit.WebViewClient() {
                        @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, android.webkit.WebResourceRequest request) {
                            String page = "<!doctype html><title>Native navigation fixture</title><p>" + request.getUrl().getPath() + "</p>";
                            return new android.webkit.WebResourceResponse("text/html", "UTF-8",
                                new java.io.ByteArrayInputStream(page.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                        }
                        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { client.onPageStarted(view, url, icon); }
                        @Override public void onPageFinished(WebView view, String url) { client.onPageFinished(view, url); }
                    });
                    web.loadUrl(first);
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
            });
            WebView web = ref.get();
            waitJs(web, "location.pathname === '/native-navigation-qa/first' && document.readyState === 'complete'");
            main(() -> web.loadUrl(second));
            waitJs(web, "location.pathname === '/native-navigation-qa/second' && document.readyState === 'complete'");
            scenario.onActivity(activity -> {
                assertTrue("The retained page has actual WebView history", web.canGoBack());
                // Show the actual connection-error UI without a network request.
                // WebResourceError has no public constructor for a callback fixture.
                try {
                    java.lang.reflect.Method showError = MainActivity.class.getDeclaredMethod("showError", int.class);
                    showError.setAccessible(true);
                    showError.invoke(activity, R.string.error_connection);
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
                assertTrue(activity.findViewById(android.R.id.button1).isShown());
                assertNull("Native error hides the retained WebView", web.getParent());
                activity.onBackPressed();
            });
            waitJs(web, "location.pathname === '/native-navigation-qa/first' && document.readyState === 'complete'");
            scenario.onActivity(activity -> {
                assertNotNull("Back reattaches the previous page instead of navigating invisibly", web.getParent());
                assertTrue("The previous page is visible after Back", web.isShown());
                assertNull("Back removes the obsolete native error action", activity.findViewById(android.R.id.button1));
            });
            screenshot("android-native-error-back-recovered");
        }
    }
    @Test public void serviceRegistersItsSession() throws Exception {
        PlaybackService service = bind(); AtomicReference<Integer> count = new AtomicReference<>();
        main(() -> count.set(service.getSessions().size()));
        assertEquals("Native session must be registered with its foreground service", Integer.valueOf(1), count.get());
    }
    @Test public void liveGuestSongReportsActualPlaybackOrProviderFailure() throws Exception {
        org.junit.Assume.assumeFalse("Live playback qualification is opt-in",
            "1".equals(InstrumentationRegistry.getArguments().getString("qaSkipLive")));
        final int priorBuildDocuments = QaCurrentWeb.mainDocumentCount();
        final String probe;
        try (java.io.InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("live-playback-probe.js")) {
            probe = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        CountDownLatch cookies = new CountDownLatch(1);
        main(() -> android.webkit.CookieManager.getInstance().removeAllCookies(done -> cookies.countDown()));
        assertTrue("Guest profile cookies cleared", cookies.await(10, TimeUnit.SECONDS));
        AtomicReference<WebView> ref = new AtomicReference<>();
        org.json.JSONObject report = new org.json.JSONObject();
        report.put("androidApi", android.os.Build.VERSION.SDK_INT);
        android.media.AudioManager output = (android.media.AudioManager)context.getSystemService(Context.AUDIO_SERVICE);
        report.put("systemMusicVolume", output.getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
        report.put("systemMusicMaximum", output.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC));
        report.put("webViewVersion", WebView.getCurrentWebViewPackage().versionName);
        report.put("appVersion", context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName);
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try {
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(instance); ref.set(web); web.stopLoading();
                    android.webkit.ServiceWorkerController.getInstance().setServiceWorkerClient(null);
                    android.webkit.WebStorage.getInstance().deleteAllData();
                    web.clearCache(true);
                    QaCurrentWeb.install(web);
                    // A real navigation can replace the initial document while
                    // search hydration settles. Observe every trusted document,
                    // including one created after the first native screen tap.
                    boolean atDocumentStart = androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT);
                    report.put("documentStartProbeSupported", atDocumentStart);
                    if (atDocumentStart) androidx.webkit.WebViewCompat.addDocumentStartJavaScript(web, probe, java.util.Collections.singleton(MediaPolicy.ORIGIN));
                    web.loadUrl(MediaPolicy.ORIGIN + "/search/Cartoon%20On%20On%20NCS?type=video");
                } catch (ReflectiveOperationException | org.json.JSONException error) { throw new RuntimeException(error); }
            });
            WebView web = ref.get();
            main(() -> { try { report.put("requiresSeparateMediaGesture", web.getSettings().getMediaPlaybackRequiresUserGesture()); } catch (org.json.JSONException error) { throw new RuntimeException(error); } });
            report.put("webMode", QaCurrentWeb.mode());
            report.put("webSourceCommit", QaCurrentWeb.sourceCommit());
            try {
                waitJs(web, "!!document.querySelector('input[role=combobox]')");
                waitJs(web, "!!document.querySelector('[data-search-track] button[aria-label^=\"Play \"]')");
                assertTrue("The live song probe must receive this runner build, never cached deployed HTML", !QaCurrentWeb.enabled() || QaCurrentWeb.mainDocumentCount() > priorBuildDocuments);
                // Idempotent fallback for old WebViews without document-start
                // support, installed only after the actual result list exists.
                js(web, probe);
                waitJs(web, "window.qaLivePlayback?.snapshot()?.schemaVersion===1");
                screenshot("live-playback-before");
                tap(web, "[data-search-track] button[aria-label^='Play ']");
                waitJs(web, "!!document.querySelector('[data-testid=\"player-dock\"] [aria-label^=\"Expand player:\"]')");
                org.json.JSONObject sample = new org.json.JSONObject();
                boolean played = false;
                long started = android.os.SystemClock.elapsedRealtime();
                for (int i = 0; i < 90; i++) {
                    sample = liveSample(web);
                    if (sample.optInt("schemaVersion") != 1 || sample.optJSONArray("providerErrors") == null
                        || sample.optJSONArray("media") == null || sample.optJSONObject("ui") == null) {
                        report.put("outcome", "playback_probe_lost");
                        report.put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
                        report.put("sample", sample);
                        report.put("currentSourceRequests", QaCurrentWeb.requestCount());
                        evidence("live-playback", report);
                        screenshot("live-playback-incomplete");
                        fail("The live playback probe lost its document/schema; no playback result may be inferred. See live-playback.json");
                    }
                    org.json.JSONObject youtube = sample.optJSONObject("youtube");
                    boolean embedded = youtube != null && youtube.optInt("state", -1) == 1 && youtube.optDouble("position", 0) > 2
                        && youtube.has("muted") && !youtube.isNull("muted") && !youtube.optBoolean("muted", true) && youtube.optDouble("volume", 0) > 0;
                    org.json.JSONArray media = sample.optJSONArray("media");
                    boolean nativePlaying = false;
                    if (media != null) for (int index = 0; index < media.length(); index++) {
                        org.json.JSONObject audio = media.getJSONObject(index);
                        if (audio.optBoolean("native") && !audio.optBoolean("paused", true) && !audio.optBoolean("muted", true) && audio.optDouble("volume", 0) > 0 && audio.optDouble("position", 0) > 2) nativePlaying = true;
                    }
                    if (embedded || nativePlaying) { played = true; break; }
                    if (sample.getJSONArray("providerErrors").length() > 0 && android.os.SystemClock.elapsedRealtime() - started > 12_000 && !sample.getJSONObject("ui").optBoolean("pauseVisible")) break;
                    Thread.sleep(500);
                }
                report.put("outcome", played ? "playback_progress_with_nonzero_output_settings" : "no_verified_playback");
                report.put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
                report.put("sample", sample);
                report.put("currentSourceRequests", QaCurrentWeb.requestCount());
                report.put("currentBuildDocuments", QaCurrentWeb.mainDocumentCount());
                report.put("physicalSpeakerAudibilityVerified", false);
                screenshot("live-playback-result");
                evidence("live-playback", report);
                System.out.println("ANDROID_QA_LIVE_PLAYBACK " + report);
                assertTrue("Current-source staging must actually serve the compiled web build", !QaCurrentWeb.enabled() || QaCurrentWeb.requestCount() > 0);
                if (played) {
                    tap(web, "[data-testid='player-dock'] button[aria-label='Pause']");
                    waitJs(web, "(()=>{const s=qaLivePlayback.snapshot();return s.youtube.state===2||s.media.some(m=>m.native&&m.paused)})()");
                    org.json.JSONObject paused = liveSample(web);
                    Thread.sleep(1500);
                    org.json.JSONObject afterPause = liveSample(web);
                    org.json.JSONObject pausedYoutube = paused.getJSONObject("youtube");
                    if (pausedYoutube.optInt("state", -1) == 2) {
                        assertEquals("Embedded playback stays paused", pausedYoutube.optDouble("position"), afterPause.getJSONObject("youtube").optDouble("position"), .3);
                    }
                    report.put("pauseVerified", true); report.put("pausedSample", paused);
                    evidence("live-playback", report);
                    screenshot("live-playback-paused");
                } else {
                    assertFalse("A provider that produced no verified playback must not leave a false Pause/playing control; see live-playback.json", sample.getJSONObject("ui").optBoolean("pauseVisible"));
                    assertTrue("An unsuccessful song tap must show visible playback recovery feedback", sample.getJSONObject("ui").optBoolean("feedbackVisible"));
                }
                verifyLiveManualSkip(web, report);
            } finally {
                if (!report.has("outcome")) { report.put("outcome", "could_not_reach_playback_probe"); report.put("currentSourceRequests", QaCurrentWeb.requestCount()); evidence("live-playback", report); screenshot("live-playback-incomplete"); }
            }
        }
    }
    @Test public void nativeRendererDecodesSourceOpusAndAacInStereo() throws Exception {
        PlaybackService service = bind();
        Field factoryField = PlaybackService.class.getDeclaredField("sourceFactory"); factoryField.setAccessible(true);
        org.json.JSONArray results = new org.json.JSONArray();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            for (String codec : new String[]{"opus", "aac"}) {
                byte[] audio;
                try (java.io.InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("quality-" + codec + (codec.equals("opus") ? ".webm" : ".m4a"))) { audio = in.readAllBytes(); }
                String id = "audio_" + java.util.UUID.randomUUID();
                AtomicReference<org.json.JSONObject> qualityScope = new AtomicReference<>();
                String expectedMime = codec.equals("opus") ? "audio/opus" : "audio/mp4a-latm";
                main(() -> {
                    try {
                        ((DefaultMediaSourceFactory)factoryField.get(service)).setDataSourceFactory(() -> new ByteArrayDataSource(audio));
                        AtomicReference<org.json.JSONObject> reply = new AtomicReference<>();
                        PlaybackService.Sink sink = message -> { try { reply.set(new org.json.JSONObject(message)); } catch (org.json.JSONException error) { throw new RuntimeException(error); } };
                        service.command(new org.json.JSONObject().put("id", id).put("action", "transportHello")
                            .put("requestId", java.util.UUID.randomUUID().toString()).put("supportedTransportVersions", new org.json.JSONArray().put(2).put(1)), sink);
                        org.json.JSONObject caps = reply.get();
                        org.json.JSONObject scope = new org.json.JSONObject().put("version", 2).put("engineId", caps.getString("engineId")).put("bindingId", caps.getString("issuedBindingId"));
                        qualityScope.set(scope);
                        service.command(new org.json.JSONObject().put("id", id).put("action", "transportBind").put("version", 2)
                            .put("requestId", java.util.UUID.randomUUID().toString()).put("engineId", caps.getString("engineId"))
                            .put("bindingId", caps.getString("issuedBindingId")).put("expectedBindingId", org.json.JSONObject.NULL).put("bindGrant", caps.getString("bindGrant")), sink);
                        service.command(new org.json.JSONObject().put("id", id).put("action", "load").put("requestId", java.util.UUID.randomUUID().toString())
                            .put("transport", scope).put("title", "Synthetic codec fixture").put("url", MediaPolicy.ORIGIN + "/v1/assets/00000000000000000000000000000001?signature=synthetic"), sink);
                        service.command(new org.json.JSONObject().put("id", id).put("action", "volume").put("requestId", java.util.UUID.randomUUID().toString()).put("transport", scope).put("value", .36), sink);
                        service.command(new org.json.JSONObject().put("id", id).put("action", "play").put("transport", new org.json.JSONObject(scope.toString()).put("webRevision", 1)), sink);
                    } catch (Exception error) { throw new RuntimeException(error); }
                });
                AtomicReference<org.json.JSONObject> measurement = new AtomicReference<>();
                for (int attempt = 0; attempt < 100 && measurement.get() == null; attempt++) {
                    main(() -> {
                        // The session owns a forwarding transport wrapper; inspect the actual decoder.
                        androidx.media3.exoplayer.ExoPlayer player;
                        try {
                            Field playersField = PlaybackService.class.getDeclaredField("players"); playersField.setAccessible(true);
                            player = ((java.util.Map<String, androidx.media3.exoplayer.ExoPlayer>)playersField.get(service)).get(id);
                        } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
                        androidx.media3.exoplayer.DecoderCounters counters = player.getAudioDecoderCounters();
                        if (counters != null) counters.ensureUpdated();
                        androidx.media3.common.Format format = player.getAudioFormat();
                        if (player.isPlaying() && player.getCurrentPosition() > 1000 && format != null && counters != null && counters.renderedOutputBufferCount > 0) {
                            assertEquals(expectedMime, format.sampleMimeType);
                            assertEquals("Source sample rate", 48000, format.sampleRate);
                            assertEquals("Source stereo channels", 2, format.channelCount);
                            assertEquals("Native output respects Quiet/master gain", .36f, player.getVolume(), .001f);
                            try { measurement.set(new org.json.JSONObject().put("codec", codec).put("mimeType", format.sampleMimeType).put("sampleRateHz", format.sampleRate).put("channels", format.channelCount).put("decodedOutputBuffers", counters.renderedOutputBufferCount).put("positionMs", player.getCurrentPosition()).put("volume", player.getVolume())); }
                            catch (org.json.JSONException error) { throw new RuntimeException(error); }
                        }
                    });
                    if (measurement.get() == null) Thread.sleep(100);
                }
                assertNotNull("Native renderer must decode actual " + codec + " source buffers", measurement.get());
                results.put(measurement.get());
                main(() -> { try { service.command(new org.json.JSONObject().put("id", id).put("action", "release").put("requestId", java.util.UUID.randomUUID().toString()).put("transport", qualityScope.get()), message -> {}); } catch (Exception error) { throw new RuntimeException(error); } });
            }
        } finally {
            main(service::releaseAll);
            evidence("audio-quality", new org.json.JSONObject().put("syntheticSource", true).put("liveYtDlp", false).put("results", results));
        }
    }
    @Test public void nativeBridgePlaysInBackgroundAndHonorsMediaControls() throws Exception {
        PlaybackService service = bind(); byte[] audio = tone();
        Field factoryField = PlaybackService.class.getDeclaredField("sourceFactory"); factoryField.setAccessible(true);
        main(() -> { try { ((DefaultMediaSourceFactory)factoryField.get(service)).setDataSourceFactory(() -> new ByteArrayDataSource(audio)); } catch (Exception e) { throw new RuntimeException(e); } });
        String fixture;
        try (java.io.InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("native-qa.html")) { fixture = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8); }
        AtomicReference<WebView> ref = new AtomicReference<>();
        AtomicReference<MainActivity> originalActivity = new AtomicReference<>();
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(instance -> {
                try {
                    originalActivity.set(instance);
                    Field field = MainActivity.class.getDeclaredField("web"); field.setAccessible(true);
                    WebView web = (WebView)field.get(instance); ref.set(web); web.stopLoading();
                    String fixtureUrl = MediaPolicy.ORIGIN + "/?android-qa=1";
                    android.webkit.WebViewClient delegate = web.getWebViewClient();
                    // Use a normal HTTPS navigation entry: loadDataWithBaseURL's
                    // virtual history URL does not follow client-side replaceState.
                    java.util.function.Function<android.webkit.WebResourceRequest, android.webkit.WebResourceResponse> respond = request ->
                        new android.webkit.WebResourceResponse("text/html", "UTF-8", new java.io.ByteArrayInputStream(
                            (fixtureUrl.equals(request.getUrl().toString()) ? fixture : "").getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                    web.setWebViewClient(new android.webkit.WebViewClient() {
                        @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, android.webkit.WebResourceRequest request) { return respond.apply(request); }
                        @Override public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) { return delegate.shouldOverrideUrlLoading(view, request); }
                        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { delegate.onPageStarted(view, url, icon); }
                        @Override public void onPageFinished(WebView view, String url) { delegate.onPageFinished(view, url); }
                        @Override public void onReceivedError(WebView view, android.webkit.WebResourceRequest request, android.webkit.WebResourceError error) { delegate.onReceivedError(view, request, error); }
                        @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) { return delegate.onRenderProcessGone(view, detail); }
                    });
                    android.webkit.ServiceWorkerController.getInstance().setServiceWorkerClient(new android.webkit.ServiceWorkerClient() {
                        @Override public android.webkit.WebResourceResponse shouldInterceptRequest(android.webkit.WebResourceRequest request) { return respond.apply(request); }
                    });
                    web.loadUrl(fixtureUrl);
                } catch (Exception e) { throw new RuntimeException(e); }
            });
            WebView web = ref.get(); waitJs(web, "window.qaReady === true");
            assertEquals("The actual APK and production adapter must negotiate ordered transport", "true", js(web, "qaDeck.orderedTransport === true"));
            assertEquals("The actual native producer and renderer must use D07", "2", js(web, "qaDeck.nativeTransportVersion"));
            assertEquals("Production resolver reached the isolated API", "true", js(web, "qaResolveRequests > 0"));
            System.out.println("ANDROID_QA_WEBVIEW " + WebView.getCurrentWebViewPackage().versionName);
            System.out.println("ANDROID_QA_ABORT_ANY " + js(web, "typeof AbortSignal.any"));
            js(web, "document.getElementById('play').click()"); waitJs(web, "qaDeck.getCurrentTime() > 1 && qaDeck.getPlayerState() === 1");
            AtomicReference<Boolean> decodedAudio = new AtomicReference<>(false);
            main(() -> {
                androidx.media3.exoplayer.ExoPlayer active;
                try {
                    Field playersField = PlaybackService.class.getDeclaredField("players"); playersField.setAccessible(true);
                    Field activeField = PlaybackService.class.getDeclaredField("activeId"); activeField.setAccessible(true);
                    active = ((java.util.Map<String, androidx.media3.exoplayer.ExoPlayer>)playersField.get(service)).get(activeField.get(service));
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
                androidx.media3.exoplayer.DecoderCounters counters = active.getAudioDecoderCounters();
                if (counters != null) counters.ensureUpdated();
                decodedAudio.set(active.isPlaying() && active.getVolume() > 0 && active.getAudioFormat() != null
                    && counters != null && counters.renderedOutputBufferCount > 0
                    && active.getAudioAttributes().usage == androidx.media3.common.C.USAGE_MEDIA);
                System.out.println("ANDROID_QA_NATIVE_AUDIO playing=" + active.isPlaying() + " volume=" + active.getVolume()
                    + " decodedOutputBuffers=" + (counters == null ? 0 : counters.renderedOutputBufferCount)
                    + " audioFormat=" + (active.getAudioFormat() == null ? "none" : active.getAudioFormat().sampleMimeType));
            });
            assertTrue("The native audio renderer must decode output buffers at a nonzero volume", decodedAudio.get());
            // Hold actual producer frames, not hand-written envelopes. An old
            // playing observation after local Pause must stay telemetry-only;
            // later explicit MediaSession Play must win over the delayed ACK.
            js(web, "(()=>{const bridge=HayKasaAndroidMedia;const receive=bridge.onmessage;window.qaHeldFrames=[];window.qaHoldReplies=true;bridge.onmessage=message=>{const value=JSON.parse(message.data);if(window.qaHoldReplies&&value.transport&&value.transport.snapshot.intent.origin!=='system')qaHeldFrames.push(message);else receive(message)};window.qaFlushReplies=()=>{window.qaHoldReplies=false;const frames=qaHeldFrames.splice(0);for(const frame of frames)receive(frame)}})()");
            waitJs(web, "qaHeldFrames.some(m=>JSON.parse(m.data).transport.snapshot.observed.isPlaying)");
            js(web, "document.getElementById('pause').click();window.qaPlayingEventsAfterPause=qaEvents.filter(e=>e===1).length");
            // Deliver the saved old playing frame through the real consumer
            // while native Pause acknowledgement remains withheld.
            js(web, "(()=>{const old=qaHeldFrames.find(m=>JSON.parse(m.data).transport.snapshot.observed.isPlaying);window.qaHoldReplies=false;HayKasaAndroidMedia.onmessage(old);window.qaHoldReplies=true})()");
            assertEquals("Stale playing cannot undo pending local Pause", "true", js(web, "qaDeck.nativePlayIntent===false && qaEvents.filter(e=>e===1).length===qaPlayingEventsAfterPause"));
            AtomicReference<Boolean> nativePaused = new AtomicReference<>(false);
            for (int i = 0; i < 50; i++) {
                main(() -> nativePaused.set(!service.getSessions().get(0).getPlayer().getPlayWhenReady()));
                if (nativePaused.get()) break;
                Thread.sleep(100);
            }
            assertTrue("Native must apply Pause before explicit system Play", nativePaused.get());
            shell("cmd media_session dispatch play");
            waitJs(web, "qaDeck.nativePlayIntent===true && qaDeck.getPlayerState()===1");
            js(web, "qaFlushReplies()");
            waitJs(web, "qaDeck.getPlayerState()===1 && qaDeck.nativeObservedPlaying===true");
            assertEquals("Delayed Pause ACK must not replace system intent with corrective web Play", "system", transportSnapshot(service).intent().origin());
            assertEquals("Ordered integration must not hide transport/decoder failures", "true", js(web, "!window.qaTransportError&&!window.qaFailure"));
            // A real rebind reports the current decoder state and position;
            // it must not replay the renderer's earlier Play/seek/load.
            js(web, "window.qaReconnectDone=false;qaDeck.reconnectControls().then(()=>{window.qaReconnectDone=true},()=>{window.qaReconnectFailed=true})");
            waitJs(web, "qaReconnectDone===true && qaDeck.getPlayerState()===1");
            assertEquals("Rebind is not an explicit new Play", 0, transportSnapshot(service).processed());
            assertEquals("Rebind preserves native intent as baseline", "baseline", transportSnapshot(service).intent().origin());
            screenshot("native-playing");
            ActivityManager manager = (ActivityManager)context.getSystemService(Context.ACTIVITY_SERVICE);
            assertTrue("Playing audio needs a foreground notification service", manager.getRunningServices(100).stream().anyMatch(s -> s.service.getClassName().equals(PlaybackService.class.getName()) && s.foreground));
            js(web, "window.qaDocumentIdentity = {}; window.qaOriginalBridge = HayKasaAndroidMedia; history.replaceState(null, '', '/search?android-qa=1')");
            AtomicReference<Boolean> noNativeHistory = new AtomicReference<>();
            AtomicReference<String> nativeRoute = new AtomicReference<>();
            for (int i = 0; i < 50; i++) {
                main(() -> {
                    web.clearHistory();
                    nativeRoute.set(web.getUrl());
                    noNativeHistory.set(!web.canGoBack() && "/search".equals(android.net.Uri.parse(web.getUrl()).getPath()));
                });
                if (noNativeHistory.get()) break;
                Thread.sleep(100);
            }
            assertTrue("Search fallback is exercised without native WebView history; native=" + nativeRoute.get() + "; js=" + js(web, "location.href"), noNativeHistory.get());
            double beforeRouteBack = Double.parseDouble(js(web, "qaDeck.getCurrentTime()"));
            shell("input keyevent KEYCODE_BACK");
            waitJs(web, "location.pathname === '/' && qaDeck.getPlayerState() === 1 && qaDeck.getCurrentTime() > " + (beforeRouteBack + 1));
            assertEquals("Route Back preserves the document and native bridge", "true", js(web, "!!window.qaDocumentIdentity && window.qaOriginalBridge === HayKasaAndroidMedia && qaDeck.androidNative === true"));
            shell("input keyevent KEYCODE_HOME");
            Thread.sleep(4000);
            assertTrue("Playback must advance after leaving the app", Double.parseDouble(js(web, "qaDeck.getCurrentTime()")) > 4);
            shell("cmd media_session dispatch pause");
            waitJs(web, "qaDeck.getPlayerState() === 2"); double paused = Double.parseDouble(js(web, "qaDeck.getCurrentTime()")); Thread.sleep(1000);
            assertEquals("Pause remains paused", paused, Double.parseDouble(js(web, "qaDeck.getCurrentTime()")), .15);
            shell("cmd media_session dispatch play"); waitJs(web, "qaDeck.getPlayerState() === 1");
            js(web, "qaDeck.seekTo(45)"); waitJs(web, "qaDeck.getCurrentTime() >= 45");
            // Exercise the actual notification intent, rather than a test-only launch flag.
            main(() -> {
                try { service.getSessions().get(0).getSessionActivity().send(); }
                catch (android.app.PendingIntent.CanceledException error) { throw new RuntimeException(error); }
            });
            waitActivityStage(originalActivity.get(), androidx.test.runner.lifecycle.Stage.RESUMED, "Notification resumes the original activity and playback bridge");
            screenshot("native-resumed");
            main(web::clearHistory);
            double beforeRootBack = Double.parseDouble(js(web, "qaDeck.getCurrentTime()"));
            shell("input keyevent KEYCODE_BACK");
            waitActivityStage(originalActivity.get(), androidx.test.runner.lifecycle.Stage.STOPPED, "Root Back backgrounds the activity without destroying its playback bridge");
            waitJs(web, "qaDeck.getCurrentTime() > " + (beforeRootBack + 1));
            shell("am start -W -f 0x00020000 -n " + context.getPackageName() + "/" + MainActivity.class.getName());
            waitActivityStage(originalActivity.get(), androidx.test.runner.lifecycle.Stage.RESUMED, "Returning after root Back resumes the original activity");
            assertEquals("Returning after root Back retains the original playback fixture", "true", js(web, "window.qaReady === true && qaDeck.getPlayerState() === 1"));
            screenshot("native-back-resumed");
            js(web, "qaDeck.loadVideoById({videoId:'synthetic02',title:'HeyKasa next emulator tone',startSeconds:0})");
            waitJs(web, "qaDeck.getVideoData().video_id === 'synthetic02' && qaDeck.getPlayerState() === 1 && qaDeck.getCurrentTime() > 1 && qaDeck.getCurrentTime() < 30");
            AtomicReference<String> notificationTitle = new AtomicReference<>();
            main(() -> notificationTitle.set(String.valueOf(service.getSessions().get(0).getPlayer().getMediaMetadata().title)));
            assertEquals("Reusing the native deck updates Android media-session metadata", "HeyKasa next emulator tone", notificationTitle.get());
            // Exercise more than one replacement after lifecycle/media controls.
            // A later pass does not erase a previous failure; selected producer
            // frames in waitJs identify the origin if an unexpected Pause recurs.
            org.json.JSONArray replacementCycles = new org.json.JSONArray();
            org.json.JSONObject replacementReport = new org.json.JSONObject()
                .put("androidApi", android.os.Build.VERSION.SDK_INT)
                .put("synthetic", true).put("expectedCycles", 20)
                .put("cycles", replacementCycles);
            for (int replacement = 3; replacement <= 22; replacement++) {
                org.json.JSONObject cycle = new org.json.JSONObject()
                    .put("index", replacement - 2).put("startedAt", System.currentTimeMillis())
                    .put("rapidSelection", replacement % 2 == 0).put("completed", false);
                replacementCycles.put(cycle);
                evidence("native-replacement-cycles", replacementReport);
                shell("input keyevent KEYCODE_HOME");
                waitActivityStage(originalActivity.get(), androidx.test.runner.lifecycle.Stage.STOPPED, "Replacement cycle actually backgrounds the activity");
                main(() -> {
                    try { service.getSessions().get(0).getSessionActivity().send(); }
                    catch (android.app.PendingIntent.CanceledException error) { throw new RuntimeException(error); }
                });
                waitActivityStage(originalActivity.get(), androidx.test.runner.lifecycle.Stage.RESUMED, "Replacement cycle resumes the same activity");
                String nextId = "synthetic" + (replacement < 10 ? "0" : "") + replacement;
                // A rapid abandoned selection must not stop the winning source.
                // This is one attempt per cycle, never a retry of a failed assertion.
                String rapid = replacement % 2 == 0
                    ? "qaDeck.loadVideoById({videoId:'synthetic99',title:'Superseded emulator selection',startSeconds:0});" : "";
                js(web, rapid + "qaDeck.loadVideoById({videoId:'" + nextId + "',title:'Repeated emulator replacement',startSeconds:0})");
                waitJs(web, "qaDeck.getVideoData().video_id === '" + nextId + "' && qaDeck.getPlayerState() === 1 && qaDeck.getCurrentTime() > 1 && qaDeck.getCurrentTime() < 30");
                assertTrue("Source replacement must retain its actual native Play decision", transportSnapshot(service).intent().playWhenReady());
                waitJs(web, "qaDeck.getVideoData().video_id === '" + nextId + "' && qaDeck.getPlayerState() === 1 && qaDeck.getCurrentTime() > 4 && qaDeck.getCurrentTime() < 30");
                OrderedTransport.Snapshot actual = transportSnapshot(service);
                assertTrue("Native decoder keeps playing after the replacement settles", actual.observed().isPlaying());
                assertTrue("A settled replacement keeps its native Play intent", actual.intent().playWhenReady());
                cycle.put("completed", true).put("finishedAt", System.currentTimeMillis())
                    .put("position", actual.observed().position()).put("intentOrigin", actual.intent().origin())
                    .put("intentRevision", actual.intent().revision()).put("playing", actual.observed().isPlaying());
                evidence("native-replacement-cycles", replacementReport);
            }
            js(web, "qaDeck.cueVideoById({videoId:'synthetic03',title:'Cued emulator tone'})");
            AtomicReference<Boolean> emptySession = new AtomicReference<>(false);
            for (int i = 0; i < 30; i++) {
                main(() -> emptySession.set(service.getSessions().get(0).getPlayer().getCurrentMediaItem() == null));
                if (emptySession.get()) break;
                Thread.sleep(100);
            }
            assertTrue("Cueing a new track releases the previous native session", emptySession.get());
            shell("cmd media_session dispatch play");
            assertEquals("System Play cannot resume the retired source", "false", js(web, "qaDeck.getPlayerState() === 1"));
            js(web, "qaDeck.playVideo()");
            waitJs(web, "qaDeck.getVideoData().video_id === 'synthetic03' && qaDeck.getPlayerState() === 1");
            AtomicReference<android.media.session.MediaController> retiredController = new AtomicReference<>();
            AtomicReference<String> retiredId = new AtomicReference<>();
            Field activeField = PlaybackService.class.getDeclaredField("activeId"); activeField.setAccessible(true);
            Field playersField = PlaybackService.class.getDeclaredField("players"); playersField.setAccessible(true);
            Field orderedField = PlaybackService.class.getDeclaredField("ordered"); orderedField.setAccessible(true);
            main(() -> {
                try {
                    retiredId.set((String)activeField.get(service));
                    retiredController.set(new android.media.session.MediaController(context,
                        service.getSessions().get(0).getPlatformToken()));
                } catch (IllegalAccessException error) { throw new AssertionError(error); }
            });
            assertNotNull("Account clear starts with a real native source", retiredId.get());
            // This invokes the production account-storage module, whose actual
            // event must synchronously retire the production adapter's source.
            js(web, "qaClearAccount()");
            waitJs(web, "qaDeck.getPlayerState() !== 1 && qaDeck.nativePlayIntent === false && qaDeck.nativeObservedPlaying === false");
            AtomicReference<Boolean> accountReleased = new AtomicReference<>(false);
            for (int attempt = 0; attempt < 50; attempt++) {
                main(() -> {
                    try {
                        accountReleased.set(((java.util.Map<?, ?>)playersField.get(service)).isEmpty()
                            && !((OrderedMediaBridge)orderedField.get(service)).contains(retiredId.get())
                            && service.getSessions().get(0).getPlayer().getCurrentMediaItem() == null);
                    } catch (IllegalAccessException error) { throw new AssertionError(error); }
                });
                if (accountReleased.get()) break;
                Thread.sleep(100);
            }
            assertTrue("Account clear releases both native source and scoped binding", accountReleased.get());
            retiredController.get().getTransportControls().play();
            shell("cmd media_session dispatch play");
            js(web, "qaDeck.playVideo();qaDeck.seekTo(1);qaDeck.setVolume(50)");
            Thread.sleep(1000);
            assertEquals("A stale deck cannot restart account-owned playback", "true",
                js(web, "qaDeck.getPlayerState() !== 1 && qaDeck.nativePlayIntent === false && qaDeck.nativeObservedPlaying === false"));
            main(() -> {
                try {
                    assertTrue("Stale platform and web controls cannot recreate the released native source",
                        ((java.util.Map<?, ?>)playersField.get(service)).isEmpty());
                    assertNull(service.getSessions().get(0).getPlayer().getCurrentMediaItem());
                    assertFalse(service.getSessions().get(0).getPlayer().getPlayWhenReady());
                } catch (IllegalAccessException error) { throw new AssertionError(error); }
            });
            js(web, "qaDeck.destroy()");
        } finally {
            main(() -> { service.releaseAll(); android.webkit.ServiceWorkerController.getInstance().setServiceWorkerClient(null); });
            context.stopService(new Intent(context, PlaybackService.class));
        }
    }
}
