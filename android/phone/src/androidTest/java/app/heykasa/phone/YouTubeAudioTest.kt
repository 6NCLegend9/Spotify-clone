package app.heykasa.phone

import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class YouTubeAudioTest {
    @Test fun acceptsOnlyCompleteDefaultAudioForThisVideo() {
        val id="ABcd-ef_123"
        val row=json("itag" to 140,"mimeType" to "audio/mp4; codecs=\"mp4a.40.2\"",
            "contentLength" to "4212000","approxDurationMs" to "210341",
            "url" to "https://audio.googlevideo.com/videoplayback?itag=140")
        val status=json("status" to "OK")
        val data=json("playabilityStatus" to status,
            "videoDetails" to json("videoId" to id,"lengthSeconds" to "210"),
            "streamingData" to json("adaptiveFormats" to JSONArray().put(row)))
        assertEquals(4212000L,YouTubeAudio.formats(data,id).firstOrNull()?.bytes)
        assertNull(YouTubeAudio.formats(data,"ABcd-ef_124").firstOrNull())
        for((key,value) in listOf("contentLength" to "0","contentLength" to Long.MAX_VALUE,
                "mimeType" to "video/mp4","approxDurationMs" to "70000","drmFamilies" to JSONArray(),
                "audioTrack" to json("audioIsDefault" to false),"cipher" to "encrypted",
                "url" to "https://audio.googlevideo.com.evil.invalid/videoplayback",
                "url" to "http://audio.googlevideo.com/videoplayback")) {
            val saved=row.opt(key)
            row.put(key,value)
            assertNull(YouTubeAudio.formats(data,id).firstOrNull())
            row.put(key,saved)
        }
        val alt=json("itag" to 251,"mimeType" to "audio/webm; codecs=opus","contentLength" to "4000000",
            "approxDurationMs" to "210140","url" to "https://audio.googlevideo.com/videoplayback?itag=251")
        val formats=data.getJSONObject("streamingData").getJSONArray("adaptiveFormats")
        formats.put(alt).put(alt)
        assertEquals(listOf("m4a","webm"),YouTubeAudio.formats(data,id).map { it.ext })
        row.put("contentLength",YouTubeAudio.MAX_TRACK+1)
        assertEquals("webm",YouTubeAudio.formats(data,id).single().ext)
        assertTrue(YouTubeAudio.transient(503))
        for(code in listOf(401,403,429))assertFalse(YouTubeAudio.transient(code))
        status.put("status","LOGIN_REQUIRED")
        assertNull(YouTubeAudio.formats(data,id).firstOrNull())
    }

    @Test fun nextAudioUsesOneTransferAndHandlesQueueEdits()=runBlocking {
        val calls=mutableListOf<String>()
        val next=NextAudio(this) { id ->
            calls.add(id)
            kotlinx.coroutines.delay(20)
            AudioRecording(Provider.YOUTUBE,id,"")
        }
        next.update("a",false)
        next.update("a",true)
        kotlinx.coroutines.yield()
        next.update("b",true)
        next.update("b",true)
        assertEquals("b",next.take("b")!!.await()?.stream)
        assertEquals(listOf("a","b"),calls)
        next.update("c",true)
        next.update(null,true)
        assertNull(next.take("c"))
        Unit
    }

    @Test fun cachedAudioSurvivesReplayAndEvictsOldest()=runBlocking {
        val dir=File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir,"audio-test")
        dir.mkdirs()
        val cache=YouTubeAudio(dir)
        val id="ABcd-ef_123"
        val file=File(dir,"$id.m4a")
        val stale=File(dir,"old.m4a")
        try {
            file.writeBytes(ByteArray(4)+"ftyp".toByteArray()+ByteArray(1024))
            stale.writeBytes(ByteArray(1024))
            assertEquals(Provider.YOUTUBE,cache.recording(id)?.provider)
            cache.trim(file,1500)
            assertTrue(file.isFile)
            assertFalse(stale.exists())
            cache.discard(id)
            assertFalse(file.exists())
            assertNull(cache.recording("../unsafe"))
        } finally { file.delete();stale.delete();dir.delete() }
        Unit
    }
}
