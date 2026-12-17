package app.haykasa.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONObject;

/** Verified sideload updater; QA builds use a private adb-reverse feed. */
final class SideloadQaUpdater {
    private static final String BASE = "http://127.0.0.1:8765/";
    private static final String PRODUCTION = BuildConfig.UPDATE_BASE_URL;
    private static final long MAX_APK = 100L * 1024 * 1024;
    private final Activity activity;
    private final boolean qa;
    private boolean busy;
    private File pendingInstall; // verified APK waiting for "Install unknown apps"

    SideloadQaUpdater(Activity activity, boolean qa) { this.activity = activity; this.qa = qa; }

    void check() { check(false); }

    /** Quiet: only an available update is shown; "none", unavailable and errors stay silent. */
    void check(boolean quiet) {
        if (busy) return;
        busy = true;
        new Thread(() -> {
            try {
                JSONObject manifest = new JSONObject(new String(read((qa ? BASE + "manifest.json" : PRODUCTION + "api/android/manifest"), 8192), java.nio.charset.StandardCharsets.UTF_8));
                if (!qa && !manifest.optBoolean("available")) { if (!quiet) show("Android update information is unavailable."); return; }
                long code = qa ? manifest.getLong("versionCode") : -1;
                String hash = manifest.getString("sha256").toLowerCase(Locale.ROOT);
                if (!hash.matches("[0-9a-f]{64}") || (qa && !"update.apk".equals(manifest.getString("file"))))
                    throw new IllegalArgumentException("Invalid Android update manifest");
                if (!qa && (manifest.getLong("sizeBytes") <= 0 || manifest.getLong("sizeBytes") > MAX_APK))
                    throw new IllegalArgumentException("Invalid Android update size");
                PackageInfo current = packageInfo(activity.getPackageName(), false);
                // The published APK is the one already installed: skip the 4 MB download.
                if (!qa && hash.equals(sha256(new File(activity.getApplicationInfo().sourceDir))))
                    { if (!quiet) show("No newer Android update is available."); return; }
                if (qa && code <= version(current)) { show("No newer QA update is available."); return; }
                File dir = new File(activity.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Cannot prepare update cache");
                File apk = new File(dir, "update.apk");
                String received = download(qa ? BASE + "update.apk" : PRODUCTION + "api/android/download", apk, MAX_APK);
                if ((!qa && apk.length() != manifest.getLong("sizeBytes")) || !hash.equals(received)) {
                    if (!apk.delete()) apk.deleteOnExit();
                    throw new IllegalArgumentException("Android update size or checksum does not match");
                }
                PackageInfo candidate = packageInfo(apk.getAbsolutePath(), true);
                if (!qa && candidate != null) code = version(candidate);
                if (code <= version(current)) { if (!quiet) show("No newer Android update is available."); return; }
                if (candidate == null || !activity.getPackageName().equals(candidate.packageName)
                        || version(candidate) != code || signer(current).length == 0
                        || !Arrays.equals(signer(current), signer(candidate)))
                    throw new IllegalArgumentException("Android update package, version or signature does not match");
                final long updateCode = code;
                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || activity.isDestroyed()) return;
                    new AlertDialog.Builder(activity)
                        .setTitle(qa ? "Install QA update?" : "Install Android update?")
                        .setMessage("Android will ask you to approve version " + updateCode + ". Playback may stop during installation.")
                        .setNegativeButton("Later", null)
                        .setPositiveButton("Continue", (dialog, which) -> install(apk)).show();
                });
            } catch (Exception error) {
                if (!quiet) show("Android update unavailable: " + error.getMessage());
            } finally { busy = false; }
        }, "qa-updater").start();
    }

    /** Called from onResume: continue an install once "Install unknown apps" has been granted. */
    void resumePendingInstall() {
        File apk = pendingInstall;
        if (apk == null || (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls())) return;
        pendingInstall = null;
        if (apk.isFile()) install(apk);
    }

    private void install(File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            pendingInstall = apk;
            new AlertDialog.Builder(activity).setMessage("Allow HeyKasa to install this update. The installation continues when you come back.")
                .setPositiveButton("Open settings", (d, w) -> activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())))).setNegativeButton("Cancel", null).show();
            return;
        }
        new Thread(() -> {
            PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(activity.getPackageName());
            if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
            int sessionId = -1;
            try {
                sessionId = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    try (FileInputStream input = new FileInputStream(apk);
                         OutputStream output = session.openWrite("HeyKasa-Android.apk", 0, apk.length())) {
                        byte[] buffer = new byte[8192]; int count;
                        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                        session.fsync(output);
                    }
                    Intent callback = new Intent(activity, UpdateInstallReceiver.class);
                    callback.setAction("app.haykasa.android.QA_INSTALL_STATUS");
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent result = PendingIntent.getBroadcast(activity, sessionId, callback, flags);
                    session.commit(result.getIntentSender());
                }
            } catch (Exception error) {
                if (sessionId >= 0) installer.abandonSession(sessionId);
                show("Android installer could not start: " + error.getMessage());
            }
        }, "qa-install").start();
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[65536]; int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        return hex(digest.digest());
    }

    private void show(String message) { activity.runOnUiThread(() -> {
        if (!activity.isFinishing() && !activity.isDestroyed()) new AlertDialog.Builder(activity)
            .setMessage(message).setPositiveButton("OK", null).show();
    }); }

    private PackageInfo packageInfo(String path, boolean archive) throws Exception {
        PackageManager pm = activity.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        return archive ? pm.getPackageArchiveInfo(path, flags) : pm.getPackageInfo(path, flags);
    }
    private static long version(PackageInfo info) { return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode; }
    private static byte[] signer(PackageInfo info) {
        android.content.pm.Signature[] signatures = Build.VERSION.SDK_INT >= 28
            ? info.signingInfo.getApkContentsSigners() : info.signatures;
        return signatures == null || signatures.length != 1 ? new byte[0] : signatures[0].toByteArray();
    }
    private static String hex(byte[] bytes) {
        StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) value.append(String.format(Locale.ROOT, "%02x", b & 255));
        return value.toString();
    }
    private static byte[] read(String address, long limit) throws Exception {
        HttpURLConnection connection = open(address, limit, 0);
        try (InputStream in = connection.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            copy(in, out, limit, null);
            return out.toByteArray();
        } finally { connection.disconnect(); }
    }
    /** Streams the download into {@code file} and returns its SHA-256 (hex). */
    private static String download(String address, File file, long limit) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        HttpURLConnection connection = open(address, limit, 0);
        try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(file)) {
            copy(in, out, limit, digest);
        } finally { connection.disconnect(); }
        return hex(digest.digest());
    }
    static void copy(InputStream in, OutputStream out, long limit, MessageDigest digest) throws java.io.IOException {
        byte[] buffer = new byte[65536]; long total = 0; int count;
        while ((count = in.read(buffer)) != -1) {
            total += count;
            if (total > limit) throw new IllegalStateException("Android update is too large");
            out.write(buffer, 0, count);
            if (digest != null) digest.update(buffer, 0, count);
        }
    }
    private static HttpURLConnection open(String address, long limit, int redirects) throws Exception {
        if (redirects > 4) throw new IllegalStateException("Too many Android download redirects");
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(15000);
        connection.setInstanceFollowRedirects(false);
        try {
            int status = connection.getResponseCode();
            if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                URL next = new URL(new URL(address), connection.getHeaderField("Location"));
                if (!address.startsWith("https://") || !"https".equals(next.getProtocol()))
                    throw new IllegalStateException("Unsafe Android download redirect");
                connection.disconnect();
                return open(next.toString(), limit, redirects + 1);
            }
            if (status != 200 || connection.getContentLength() > limit)
                throw new IllegalStateException("Local QA server did not return an update");
            return connection;
        } catch (Exception failed) {
            connection.disconnect();
            throw failed;
        }
    }
}
