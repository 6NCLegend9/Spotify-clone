package app.haykasa.android;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.annotation.RequiresApi;
import java.io.IOException;
import java.io.OutputStream;

// Saves files the website hands over as data: links (share-card images and the
// data export) into Downloads. Only these two types, and nothing over 16 MB.
final class DataUrlDownload {
    private static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final String PNG = "data:image/png;base64,";
    private static final String JSON = "data:application/json;base64,";

    static boolean save(Context context, String url) {
        if (url == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false;
        boolean png = url.startsWith(PNG);
        if (!png && !url.startsWith(JSON)) return false;
        if (url.length() > MAX_BYTES / 3 * 4 + JSON.length() + 4) return false;
        byte[] bytes;
        try { bytes = Base64.decode(url.substring((png ? PNG : JSON).length()), Base64.DEFAULT); }
        catch (IllegalArgumentException invalid) { return false; }
        if (bytes.length == 0 || bytes.length > MAX_BYTES) return false;
        String name = png ? "HeyKasa-share-" + System.currentTimeMillis() + ".png" : "heykasa-data.json";
        return write(context.getContentResolver(), name, png ? "image/png" : "application/json", bytes);
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static boolean write(ContentResolver resolver, String name, String mime, byte[] bytes) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        Uri uri;
        try { uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values); }
        catch (RuntimeException providerFailed) { return false; } // e.g. storage provider unavailable
        if (uri == null) return false;
        try (OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) throw new IOException("No output stream");
            out.write(bytes);
            return true;
        } catch (IOException | RuntimeException failed) {
            try { resolver.delete(uri, null, null); } catch (RuntimeException ignored) { /* nothing more to clean */ }
            return false;
        }
    }

    private DataUrlDownload() {}
}
