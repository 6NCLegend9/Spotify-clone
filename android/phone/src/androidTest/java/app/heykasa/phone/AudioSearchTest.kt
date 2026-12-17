package app.heykasa.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AudioSearchTest {
    private val song=Item("ABcd-ef_123","Artist – My Song","Artist",210)
    private fun audius()=json("id" to "aB12","title" to "MY SONG","duration" to 212,
        "user" to json("name" to "Artist","is_available" to true,"is_deactivated" to false),
        "is_streamable" to true,"is_available" to true,"is_unlisted" to false,"is_delete" to false,
        "is_stream_gated" to false,"access" to json("stream" to true),"permalink" to "/artist/my-song")

    @Test fun requireAnUnambiguousPublicRecording() {
        fun choose(vararg rows:JSONObject)=AudioRecording.select(
            json("data" to JSONArray(rows.toList())),song,Provider.AUDIUS)
        val match=choose(audius())!!
        assertEquals("https://api.audius.co/v1/tracks/aB12/stream?app_name=HeyKasa",match.stream)
        assertEquals("https://audius.co/artist/my-song",match.page)
        for((k,v) in listOf("title" to "My Song (live)", "title" to "My Song remix",
            "duration" to 213, "duration" to 0, "id" to "../x", "access" to json("stream" to false),
            "is_stream_gated" to true, "stream_conditions" to json("purchase" to true),
            "is_unlisted" to true, "is_streamable" to false, "is_available" to false)) {
            assertNull(choose(audius().put(k,v)))
        }
        val other=audius()
        other.getJSONObject("user").put("name","Other artist")
        assertNull(choose(other))
        assertNull(choose(audius(),audius().put("id","xy")))
        assertNull(choose())
        assertFalse(AudioRecording.eligible(song.copy(seconds=0)))
        assertFalse(AudioRecording.eligible(song.copy(artist="Unknown artist")))
        assertFalse(AudioRecording.eligible(song.copy(id="file:local")))
    }

    @Test fun validateJamendoAttributionAndTrackIdentity() {
        val jam=json("source" to "jamendo","creator" to "Artist","category" to "music","title" to "My Song",
            "duration" to 210000,"license" to "by","license_version" to "3.0",
            "license_url" to "https://creativecommons.org/licenses/by/3.0/",
            "foreign_landing_url" to "https://www.jamendo.com/track/123",
            "url" to "https://prod-1.storage.jamendo.com/?trackid=123&format=mp32")
        fun choose(row:JSONObject)=AudioRecording.select(json("results" to JSONArray().put(row)),song,Provider.JAMENDO)
        assertEquals("My Song · Artist · CC BY 3.0",choose(jam)?.credit)
        for((k,v) in listOf("source" to "other", "license" to "by-nc", "license_url" to "https://example.org/",
            "duration" to 210, "foreign_landing_url" to "https://www.jamendo.com/track/321",
            "url" to "https://example.com/audio.mp3")) {
            assertNull(choose(JSONObject(jam.toString()).put(k,v)))
        }
    }
}
