package app.heykasa.phone

import android.net.Uri
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** One speculative transfer. Only the selected queue entry may inherit its work. */
class NextAudio(private val scope:CoroutineScope, private val download:suspend (String)->AudioRecording?) {
    private var id:String?=null
    private var work:Deferred<AudioRecording?>?=null

    fun update(next:String?, playing:Boolean) {
        if(next==id)return
        work?.cancel()
        work=null
        id=null
        if(!playing || next==null)return
        id=next
        work=scope.async { download(next) }
    }

    fun take(selected:String):Deferred<AudioRecording?>? {
        val active=work.takeIf { selected==id }
        if(active==null)work?.cancel()
        work=null
        id=null
        return active
    }
}

/** Isolated public playback requests. Never supply account cookies or persist media URLs. */
class YouTubeAudio(private val directory:File) {
    data class Format(val url:HttpUrl,val bytes:Long,val ext:String,val tag:Int)
    private class Unavailable:Exception()
    private class BadFormat:Exception()
    private class Redirect(val url:HttpUrl):Exception()
    companion object {
        const val MAX_TRACK=64L*1024*1024
        const val CACHE_LIMIT=128L*1024*1024
        private const val ORIGIN="https://www.youtube.com"
        private const val VERSION="1.02"
        private val visitor=Regex(""""VISITOR_DATA"\s*:\s*"([A-Za-z0-9_%.=-]{1,1024})"""")
        private val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .connectTimeout(7,TimeUnit.SECONDS)
            .callTimeout(42,TimeUnit.SECONDS).readTimeout(12,TimeUnit.SECONDS).build()
        private val types=listOf("m4a","webm")

        fun mediaURL(url:HttpUrl)=url.isHttps && url.host.endsWith(".googlevideo.com") && url.port==443 &&
            url.username.isEmpty() && url.password.isEmpty() && url.fragment==null && url.encodedPath=="/videoplayback"

        fun formats(data:JSONObject,id:String):List<Format> {
            if(!videoId.matches(id) || data.optJSONObject("playabilityStatus")?.optString("status")!="OK")return emptyList()
            val details=data.optJSONObject("videoDetails")?:return emptyList()
            val seconds=details.optLong("lengthSeconds")
            if(details.optString("videoId")!=id || details.optBoolean("isLive") || seconds !in 1L..86400L)return emptyList()
            val stream=data.optJSONObject("streamingData")?:return emptyList()
            if(stream.has("licenseInfos"))return emptyList()
            val rows=stream.optJSONArray("adaptiveFormats")?:return emptyList()
            val choices=mutableListOf<Format>()
            for(i in 0 until rows.length()) {
                val row=rows.optJSONObject(i)?:continue
                if(row.has("drmFamilies") || row.has("signatureCipher") || row.has("cipher") ||
                    row.optJSONObject("audioTrack")?.optBoolean("audioIsDefault")==false)continue
                val type=row.optString("mimeType")
                val ext=when {
                    type.startsWith("audio/mp4;") && type.contains("mp4a.40.") -> "m4a"
                    type.startsWith("audio/webm;") && type.contains("opus") -> "webm"
                    else -> continue
                }
                val length=row.optLong("contentLength")
                if(length !in 1024L..MAX_TRACK ||
                    row.optLong("approxDurationMs") !in (seconds*1000-1500).coerceAtLeast(1)..(seconds*1000+1500))continue
                val url=row.optString("url").toHttpUrlOrNull()?:continue
                if(!mediaURL(url))continue
                choices.add(Format(url,length,ext,row.optInt("itag")))
            }
            // Prefer 128 kbps AAC. For long mixes choose a smaller representation first.
            val order=listOf(140,139,251,250,249)
            return choices.distinctBy { it.url }.sortedWith(compareBy<Format>(
                { if(it.bytes>12*1024*1024)it.bytes else 0L },
                { order.indexOf(it.tag).takeIf { index->index>=0 }?:order.size }
            )).take(6)
        }

        fun transient(status:Int)=status in listOf(408,500,502,503,504)
    }

    private suspend fun <T> fetch(request:Request.Builder,read:(Response,ResponseBody)->T):T =
        suspendCancellableCoroutine { wait ->
            val call=client.newCall(request.header("User-Agent","HeyKasa/1.0").build())
            wait.invokeOnCancellation { call.cancel() }
            call.enqueue(object:Callback {
                override fun onFailure(call:Call,e:IOException) { wait.resumeWithException(e) }
                override fun onResponse(call:Call,response:Response) {
                    try {
                        val value=response.use {
                            if(!wait.isActive)throw CancellationException()
                            if(!it.isSuccessful) {
                                if(it.code in listOf(301,302,303,307,308) && mediaURL(it.request.url)) {
                                    val next=it.header("Location")?.let { link -> it.request.url.resolve(link) }
                                    if(next!=null && mediaURL(next))throw Redirect(next)
                                }
                                if(it.header("Retry-After")!=null)throw Unavailable()
                                if(transient(it.code))throw IOException()
                                if(it.code in listOf(404,410,416))throw BadFormat()
                                throw Unavailable()
                            }
                            read(it,checkNotNull(it.body))
                        }
                        wait.resume(value)
                    } catch(e:Exception) { wait.resumeWithException(e) }
                }
            })
        }

    private suspend fun <T> retry(operation:suspend ()->T):T {
        for(attempt in 0..2) {
            currentCoroutineContext().ensureActive()
            try { return operation() }
            catch(e:IOException) {
                if(attempt==2 || e is SSLException)throw e
                client.connectionPool.evictAll()
                delay(if(attempt==0)400L else 1250L)
            }
        }
        throw Unavailable()
    }

    private suspend fun resolve(id:String,page:String):List<Format> {
        val visitorID=retry {
            fetch(Request.Builder().url(page)) { _,body ->
                val source=body.source()
                source.request(192*1024L)
                visitor.find(source.readUtf8(minOf(source.buffer.size,192*1024L)))?.groupValues?.get(1)
            }
        }?:return emptyList()
        val context=json("clientName" to "VISIONOS","clientVersion" to VERSION,"hl" to "en")
        val payload=json("context" to json("client" to context),"videoId" to id,
            "playbackContext" to json("contentPlaybackContext" to json("html5Preference" to "HTML5_PREF_WANTS")))
        val request=Request.Builder().url("$ORIGIN/youtubei/v1/player?prettyPrint=false")
            .header("Origin",ORIGIN).header("X-YouTube-Client-Name","101")
            .header("X-YouTube-Client-Version",VERSION).header("X-Goog-Visitor-Id",visitorID)
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
        return retry {
            fetch(request) { _,body ->
                val source=body.source()
                check(!source.request(4*1024*1024L+1))
                formats(JSONObject(source.readUtf8()),id)
            }
        }
    }

    private fun file(id:String,ext:String)=File(directory,"$id.$ext")
    private fun valid(file:File,ext:String):Boolean {
        if(!file.isFile || file.length() !in 1024L..MAX_TRACK)return false
        return file.inputStream().use { input ->
            val head=ByteArray(8)
            input.read(head)==8 && when(ext) {
                "webm" -> head.take(4)==listOf<Byte>(0x1a,0x45,0xdf.toByte(),0xa3.toByte())
                else -> String(head,4,4,Charsets.US_ASCII)=="ftyp"
            }
        }
    }
    fun trim(keep:File,limit:Long=CACHE_LIMIT) {
        var used=keep.length()
        val files=directory.listFiles()?:return
        for(file in files.sortedByDescending { it.lastModified() }) {
            if(file==keep)continue
            if(file.extension=="part" && System.currentTimeMillis()-file.lastModified()>180000)file.delete()
            if(file.extension !in types)continue
            if(used+file.length()>limit)file.delete() else used+=file.length()
        }
    }
    suspend fun discard(id:String)=withContext(Dispatchers.IO) {
        if(videoId.matches(id))types.forEach { file(id,it).delete() }
    }

    private suspend fun fetchMedia(url:HttpUrl,range:String,read:(Response,ResponseBody)->Unit) {
        var destination=url
        repeat(4) {
            try {
                return fetch(Request.Builder().url(destination).header("Range","bytes=$range"),read)
            } catch(move:Redirect) { destination=move.url }
        }
        throw BadFormat()
    }

    private suspend fun save(id:String,format:Format):File {
        val tmp=File.createTempFile("audio-",".part",directory)
        try {
            val range="0-${format.bytes-1}"
            fetchMedia(format.url,range) { response,body ->
                val mime=if(format.ext=="webm")"webm" else "mp4"
                if(response.code!=200 && !(response.code==206 &&
                    response.header("Content-Range")=="bytes $range/${format.bytes}"))throw BadFormat()
                if(body.contentType()?.let { it.type=="audio" && it.subtype==mime }!=true ||
                    body.contentLength() !in listOf(-1L,format.bytes))throw BadFormat()
                tmp.outputStream().use { output ->
                    val input=body.byteStream()
                    val buffer=ByteArray(32768)
                    var written=0L
                    while(written<format.bytes) {
                        val count=input.read(buffer)
                        if(count<0)throw java.io.EOFException()
                        written+=count
                        if(written>format.bytes)throw BadFormat()
                        output.write(buffer,0,count)
                    }
                    if(input.read()!=-1)throw BadFormat()
                }
            }
            currentCoroutineContext().ensureActive()
            val target=file(id,format.ext)
            if(tmp.length()!=format.bytes || !valid(tmp,format.ext))throw BadFormat()
            check(tmp.renameTo(target))
            return target
        } finally { tmp.delete() }
    }

    private suspend fun download(id:String,page:String):File? {
        client.connectionPool.evictAll()
        val candidates=resolve(id,page)
        directory.mkdirs()
        for((index,format) in candidates.withIndex()) {
            currentCoroutineContext().ensureActive()
            try {
                // On a network interruption, try the next representation before repeating one.
                return if(index==candidates.lastIndex)retry { save(id,format) } else save(id,format)
            } catch(_:BadFormat) { continue }
              catch(e:IOException) {
                if(e is SSLException || index==candidates.lastIndex)throw e
                delay(if(index==0)400L else 1250L)
            }
        }
        return null
    }

    suspend fun recording(id:String):AudioRecording?=withContext(Dispatchers.IO) {
        if(!videoId.matches(id))return@withContext null
        val page="$ORIGIN/watch?v=$id"
        try {
            val target=types.map { file(id,it) }.firstOrNull { valid(it,it.extension) }
                ?:withTimeoutOrNull(60000) { download(id,page) }?:return@withContext null
            target.setLastModified(System.currentTimeMillis())
            trim(target)
            AudioRecording(Provider.YOUTUBE,Uri.fromFile(target).toString(),page)
        } catch(e:CancellationException) { throw e }
          catch(_:Exception) { null }
    }
}
