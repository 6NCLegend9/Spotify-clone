package app.haykasa.android;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import org.junit.Test;
import static org.junit.Assert.*;

public class SideloadQaUpdaterTest {
    @Test public void copyStreamsAndHashesWithoutHoldingTheWholeDownload() throws Exception {
        byte[] apk = new byte[200_000];
        Arrays.fill(apk, (byte)7);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        SideloadQaUpdater.copy(new ByteArrayInputStream(apk), out, apk.length, digest);
        assertArrayEquals(apk, out.toByteArray());
        assertArrayEquals(MessageDigest.getInstance("SHA-256").digest(apk), digest.digest());
    }

    @Test public void copyStopsAtTheSizeLimit() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            SideloadQaUpdater.copy(new ByteArrayInputStream(new byte[100_001]), out, 100_000, null);
            fail("A download over the limit must stop");
        } catch (IllegalStateException expected) {
            assertTrue(out.size() <= 100_000);
        }
    }
}
