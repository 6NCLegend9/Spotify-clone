package app.haykasa.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONObject;

/** Private, debug-only updater fixture served through adb reverse on loopback. */
final class SideloadQaUpdater {
    private static final String BASE = "http://127.0.0.1:8765/";
    private static final long MAX_APK = 100L * 1024 * 1024;
    private final Activity activity;
    private boolean busy;

    SideloadQaUpdater(Activity activity) { this.activity = activity; }

    void check() {
        if (busy) return;
        busy = true;
        new Thread(() -> {
            try {
                JSONObject manifest = new JSONObject(new String(read(BASE + "manifest.json", 8192), java.nio.charset.StandardCharsets.UTF_8));
                int code = manifest.getInt("versionCode");
                String hash = manifest.getString("sha256").toLowerCase(Locale.ROOT);
                if (!hash.matches("[0-9a-f]{64}") || !"update.apk".equals(manifest.getString("file")))
                    throw new IllegalArgumentException("Invalid QA update manifest");
                PackageInfo current = packageInfo(activity.getPackageName(), false);
                if (code <= version(current)) { show("No newer QA update is available."); return; }
                File dir = new File(activity.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Cannot prepare update cache");
                File apk = new File(dir, "update.apk");
                byte[] bytes = read(BASE + "update.apk", MAX_APK);
                if (!hash.equals(hex(MessageDigest.getInstance("SHA-256").digest(bytes))))
                    throw new IllegalArgumentException("QA update checksum does not match");
                try (FileOutputStream out = new FileOutputStream(apk)) { out.write(bytes); }
                PackageInfo candidate = packageInfo(apk.getAbsolutePath(), true);
                if (candidate == null || !activity.getPackageName().equals(candidate.packageName)
                        || version(candidate) != code || signer(current).length == 0
                        || !Arrays.equals(signer(current), signer(candidate)))
                    throw new IllegalArgumentException("QA update package, version or signature does not match");
                activity.runOnUiThread(() -> new AlertDialog.Builder(activity)
                    .setTitle("Install QA update?")
                    .setMessage("Android will ask you to approve version " + code + ". Playback may stop during installation.")
                    .setNegativeButton("Later", null)
                    .setPositiveButton("Continue", (dialog, which) -> install(apk)).show());
            } catch (Exception error) {
                show("QA update unavailable: " + error.getMessage());
            } finally { busy = false; }
        }, "qa-updater").start();
    }

    private void install(File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(activity).setMessage("Allow HayKasa QA to install this update, then choose Check QA update again.")
                .setPositiveButton("Open settings", (d, w) -> activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())))).setNegativeButton("Cancel", null).show();
            return;
        }
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".qa-updates", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        activity.startActivity(intent);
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
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(15000);
        connection.setInstanceFollowRedirects(false);
        try {
            if (connection.getResponseCode() != 200 || connection.getContentLength() > limit)
                throw new IllegalStateException("Local QA server did not return an update");
            try (InputStream in = connection.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int count;
                while ((count = in.read(buffer)) != -1) {
                    if (out.size() + count > limit) throw new IllegalStateException("QA update is too large");
                    out.write(buffer, 0, count);
                }
                return out.toByteArray();
            }
        } finally { connection.disconnect(); }
    }
}
