package app.heykasa.phone

import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.io.IOException
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.coroutines.resume

enum class Provider(val label:String) { YOUTUBE("YouTube"), AUDIUS("Audius"), JAMENDO("Jamendo") }

data class AudioRecording(val provider:Provider, val stream:String, val page:String,
                          val license:String?=null, val credit:String?=null) {
    companion object {
        private val separators=Regex("[^\\p{L}\\p{M}\\p{N}]+")
        private val idPattern=Regex("[A-Za-z0-9]{1,32}")
        private val permalink=Regex("/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_-]+")
        private val jamendoTrack=Regex("https://www\\.jamendo\\.com/track/([0-9]{1,12})")

        private fun key(value:String)=Normalizer.normalize(value,Normalizer.Form.NFKC)
            .lowercase(Locale.ROOT).replace(separators," ").trim()

        fun eligible(song:Item)=videoId.matches(song.id) && song.seconds in 30..1800 &&
            song.artist.length<=120 && song.title.length<=150 && key(song.title).isNotEmpty() &&
            key(song.artist).let { it.isNotEmpty() && it!="unknown artist" }

        // Strip a duplicated artist, never version words or featured guests.
        fun trackName(title:String,artist:String):String {
            for(sep in listOf(" - "," – "," — ")) {
                if(sep in title && key(title.substringBefore(sep))==key(artist))return title.substringAfter(sep)
            }
            return title
        }

        fun matches(song:Item,title:String,artist:String,seconds:Double):Boolean {
            if(!seconds.isFinite() || abs(seconds-song.seconds)>2 || key(song.artist)!=key(artist))return false
            val name=key(trackName(song.title,song.artist))
            return name.isNotEmpty() && name==key(trackName(title,artist))
        }

        fun select(data:JSONObject,song:Item,provider:Provider):AudioRecording? {
            if(!eligible(song))return null
            val rows=data.optJSONArray(if(provider==Provider.AUDIUS)"data" else "results")
            return rows.objects().mapNotNull { row ->
                when(provider) {
                    Provider.YOUTUBE -> null
                    Provider.AUDIUS -> audius(row,song)
                    Provider.JAMENDO -> jamendo(row,song)
                }
            }.distinctBy { it.stream }.singleOrNull()
        }

        private fun audius(row:JSONObject,song:Item):AudioRecording? {
            val user=row.optJSONObject("user")?:return null
            val id=row.text("id")
            if(!idPattern.matches(id) ||
                !matches(song,row.text("title"),user.text("name"),row.optDouble("duration")) ||
                row.opt("is_streamable")!=true || row.opt("is_available")!=true ||
                row.opt("is_stream_gated")!=false || row.opt("is_delete")!=false ||
                row.opt("is_unlisted")!=false || user.opt("is_available")!=true ||
                user.opt("is_deactivated")!=false || row.optJSONObject("access")?.opt("stream")!=true ||
                !row.isNull("stream_conditions") || !row.isNull("access_authorities"))return null
            val path=row.text("permalink").takeIf { permalink.matches(it) } ?: "/tracks/$id"
            return AudioRecording(Provider.AUDIUS,"https://api.audius.co/v1/tracks/$id/stream?app_name=HeyKasa",
                "https://audius.co$path")
        }

        private fun jamendo(row:JSONObject,song:Item):AudioRecording? {
            val artist=row.text("creator")
            val title=row.text("title")
            if(row.text("source")!="jamendo" || row.text("category")!="music" ||
                !matches(song,title,artist,row.optDouble("duration")/1000.0))return null
            val page=row.text("foreign_landing_url")
            val id=jamendoTrack.matchEntire(page)?.groupValues?.get(1)?:return null
            val url="https://prod-1.storage.jamendo.com/?trackid=$id&format=mp32"
            val code=row.text("license")
            val version=row.text("license_version")
            if(row.text("url")!=url || code !in listOf("by","by-sa","by-nd","cc0") ||
                version !in listOf("1.0","2.0","2.5","3.0","4.0"))return null
            val path=if(code=="cc0") "publicdomain/zero" else "licenses/$code"
            val license="https://creativecommons.org/$path/$version/"
            if(row.text("license_url")!=license)return null
            val label=if(code=="cc0") "CC0" else "CC "+code.uppercase(Locale.ROOT)
            return AudioRecording(Provider.JAMENDO,url,page,license,"$title · $artist · $label $version")
        }
    }
}

// All state belongs to the deck's main dispatcher. HTTP and JSON parsing run on
// OkHttp's workers. No login, cookie jar, user identifier or private token is sent.
class AudioSearch {
    private val client=OkHttpClient.Builder().followRedirects(false)
        .callTimeout(3500,TimeUnit.MILLISECONDS).build()
    private val cooldown=mutableMapOf<Provider,Long>()
    private val cache=mutableMapOf<Item,Pair<Long,List<AudioRecording>>>()
    private data class Result(val recording:AudioRecording?=null,val ok:Boolean=false,val waitSeconds:Long=0)

    suspend fun find(song:Item):List<AudioRecording> = coroutineScope {
        if(!AudioRecording.eligible(song))return@coroutineScope emptyList()
        cache[song]?.let { if(it.first>System.currentTimeMillis())return@coroutineScope it.second }
        val results=listOf(Provider.AUDIUS,Provider.JAMENDO).map { async { search(song,it) } }.awaitAll()
        val matches=results.mapNotNull { it.recording }
        if(results.all { it.ok }) {
            if(cache.size>=64)cache.clear()
            cache[song]=(System.currentTimeMillis()+300000L) to matches
        }
        matches
    }

    private suspend fun search(song:Item,provider:Provider):Result {
        if((cooldown[provider]?:0)>System.currentTimeMillis())return Result()
        val title=AudioRecording.trackName(song.title,song.artist)
        val url=when(provider) {
            Provider.YOUTUBE -> return Result()
            Provider.AUDIUS -> "https://api.audius.co/v1/tracks/search".toHttpUrl().newBuilder()
                .addQueryParameter("query",song.artist+" "+title)
                .addQueryParameter("limit","10").addQueryParameter("app_name","HeyKasa")
            Provider.JAMENDO -> "https://api.openverse.org/v1/audio/".toHttpUrl().newBuilder()
                .addQueryParameter("q",title).addQueryParameter("creator",song.artist)
                .addQueryParameter("source","jamendo").addQueryParameter("license","by,by-sa,by-nd,cc0")
                .addQueryParameter("page_size","10")
        }.build()
        val request=Request.Builder().url(url).header("User-Agent","HeyKasa/1.0 (https://heykasa.vercel.app)").build()
        val result=suspendCancellableCoroutine<Result> { continuation ->
            val call=client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object:Callback {
                override fun onFailure(call:Call,e:IOException) { continuation.resume(Result()) }
                override fun onResponse(call:Call,response:Response) {
                    val value=runCatching {
                        response.use { r ->
                            if(r.code==429)return@use Result(waitSeconds=(r.header("Retry-After")?.toLongOrNull()?:120).coerceIn(60,86400))
                            if(r.code!=200)return@use Result()
                            val source=r.body?.source()?:return@use Result()
                            if(source.request(1048577))return@use Result()
                            val data=JSONObject(source.readUtf8())
                            Result(AudioRecording.select(data,song,provider),true)
                        }
                    }.getOrDefault(Result())
                    continuation.resume(value)
                }
            })
        }
        if(result.waitSeconds>0)cooldown[provider]=System.currentTimeMillis()+result.waitSeconds*1000
        return result
    }
}
