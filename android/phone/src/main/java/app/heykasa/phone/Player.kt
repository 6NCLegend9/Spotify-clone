package app.heykasa.phone

import android.app.Application
import android.net.Uri
import androidx.compose.runtime.*
import androidx.media3.common.*
import androidx.media3.exoplayer.ExoPlayer
import kotlinx.coroutines.*
import java.util.UUID

class Kasa: Application() {
    val model by lazy { Phone(this) }
}

data class Entry(val song:Item,val key:String=UUID.randomUUID().toString())
enum class Route { Hosted, Audio, YouTube, Local }

class Deck(private val phone:Phone) : Player.Listener {
    private val scope=phone.scope
    val engine:ExoPlayer by lazy {
        ExoPlayer.Builder(phone.app).setAudioAttributes(AudioAttributes.DEFAULT,true)
            .setHandleAudioBecomingNoisy(true).setWakeMode(C.WAKE_MODE_NETWORK).build().also { it.addListener(this) }
    }
    var queue by mutableStateOf(listOf<Entry>())
        private set
    var index by mutableIntStateOf(-1)
        private set
    val current get()=queue.getOrNull(index)?.song
    val canNext get()=index>=0 && (index+1<queue.size || repeat==1)
    var expanded by mutableStateOf(false)
    var visible by mutableStateOf(false)
        private set
    var seekRevision by mutableLongStateOf(0)
        private set
    var embeddedArt by mutableStateOf<ByteArray?>(null)
        private set
    var playing by mutableStateOf(false)
    var loading by mutableStateOf(false)
    var failure by mutableStateOf(false)
    var position by mutableLongStateOf(0)
    var duration by mutableLongStateOf(0)
    private val audioSearch=AudioSearch()
    private val onDevice=YouTubeAudio(phone.app.cacheDir.resolve("track-audio"))
    private val ahead=NextAudio(scope,onDevice::recording)
    private var lookup:Deferred<List<AudioRecording>>?=null
    private var alternatives=listOf<AudioRecording>()
    var recording by mutableStateOf<AudioRecording?>(null)
        private set
    var route by mutableStateOf<Route?>(null)
    private var hostedVideo by mutableStateOf(false)
    private var requestedVideo by mutableStateOf(false)
    val videoMode get()=route==Route.YouTube || (route==Route.Hosted && hostedVideo)
    var embed by mutableStateOf<YouTubeSession?>(null)
        private set
    var repeat by mutableIntStateOf(0)
    var shuffle by mutableStateOf(false)
    var sleepAt by mutableLongStateOf(0)
    private var timer:Job?=null
    private var natural=listOf<Entry>()
    private var task:Job?=null
    private var ticket:String?=null
    private var started=false
    private var resolvePending=false
    private var wantsPlay=false
    private var stall:Job?=null
    private var ticker:Job?=null
    private var revision=0

    init {
        scope.launch {
            snapshotFlow {
                // While watching video, use the single prefetch slot for the
                // handoff to this song instead of preparing a different song.
                val target=when {
                    current==null || phone.privateMode || phone.serverPrivate || failure -> null
                    requestedVideo && embed!=null -> current
                    repeat==2 || !canNext -> null
                    else -> queue[(index+1)%queue.size].song.takeIf { it.id!=current?.id }
                }
                val prepareNow=playing || (requestedVideo && embed!=null && loading)
                target?.takeIf { !it.local && videoId.matches(it.id) }?.id to prepareNow
            }.collect { (id,running) -> ahead.update(id,running) }
        }
    }

    private var departing:YouTubeSession?=null
    fun leavingScreen() {
        departing=embed?.takeIf { wantsPlay || playing || loading }
    }
    fun screenVisible(value:Boolean) {
        visible=value
        if(!value && videoMode && !failure) {
            if(embed!=null && departing===embed)wantsPlay=true
            if(wantsPlay || playing || loading)selectMode(false)
        }
        departing=null
    }
    fun timer(minutes:Int) {
        timer?.cancel()
        sleepAt=0
        if(minutes>0) {
            sleepAt=System.currentTimeMillis()+minutes*60000L
            timer=scope.launch { delay(minutes*60000L); pause();sleepAt=0 }
        }
    }
    fun play(rows:List<Item>, at:Int=0, shuffled:Boolean=false, open:Boolean=true) {
        if(at !in rows.indices) return
        natural=rows.map { Entry(it) }
        shuffle=shuffled
        queue=if(shuffled) natural.shuffled() else natural
        expanded=open
        pick(if(shuffled) 0 else at)
    }
    fun enqueue(item:Item,next:Boolean) {
        if(current==null) { play(listOf(item));return }
        val entry=Entry(item)
        queue=queue.toMutableList().apply { add(if(next) index+1 else size,entry) }
        natural=natural.toMutableList().apply { add(if(next) indexOf(queue[index])+1 else size,entry) }
        phone.toast(if(next)"Playing next" else "Added to queue")
    }
    fun move(from:Int,to:Int) {
        if(from !in queue.indices || to !in queue.indices || from==index) return
        val active=queue[index]
        queue=queue.toMutableList().apply { add(to,removeAt(from)) }
        index=queue.indexOf(active)
        natural=queue
        shuffle=false
    }
    fun remove(i:Int) {
        val entry=queue.getOrNull(i)?:return
        if(i==index) return
        if (i<index) index--
        queue=queue-entry
        natural=natural-entry
    }
    fun forget(id:String) {
        val active=queue.getOrNull(index) ?: return
        val remaining=queue.filterNot { it.song.id==id }
        if(remaining.size==queue.size) return
        if(remaining.isEmpty()) { clear();return }
        val before=queue.take(index).count { it.song.id!=id }
        natural=natural.filterNot { it.song.id==id }
        queue=remaining
        if(active.song.id!=id) {
            index=before
            return
        }
        // The next survivor slides into this slot. At the end, keep the
        // previous song selected but paused unless repeat-all wraps around.
        val next=if(before==remaining.size && repeat==1) 0 else before
        pick(next.coerceAtMost(remaining.lastIndex),autoplay=wantsPlay && next<remaining.size)
    }
    fun shuffle() {
        val active=queue.getOrNull(index)?:return
        shuffle=!shuffle
        if(shuffle) {
            natural=queue
            queue=queue.take(index+1)+queue.drop(index+1).shuffled()
        } else {
            queue=natural
            index=queue.indexOf(active)
        }
    }
    private fun releaseJob() {
        val saved=ticket?:return
        ticket=null
        scope.launch { runCatching { phone.api.request("media/resolve",body=json("action" to "cancel","receipt" to saved),timeout=5) } }
    }
    private fun stopAttempt() {
        revision++
        task?.cancel(); stall?.cancel();ticker?.cancel()
        lookup?.cancel();lookup=null
        alternatives=emptyList();recording=null
        releaseJob()
        resolvePending=false
        wantsPlay=false
        departing=null
        embed?.stop()
        embed=null
        engine.stop()
        engine.clearMediaItems()
        route=null
        embeddedArt=null
        playing=false;loading=false;failure=false
    }
    fun clear() {
        ahead.update(null,false)
        stopAttempt()
        timer(0);queue=emptyList();natural=emptyList();index=-1;expanded=false
    }
    fun restore(s:Item,from:Long) {
        if(!s.local || current!=null)return
        natural=listOf(Entry(s))
        queue=natural
        pick(0,from.coerceAtLeast(0),false)
    }
    fun pick(i:Int,from:Long=0,autoplay:Boolean=true,videoOnly:Boolean=false,switching:Boolean=false) {
        val song=queue.getOrNull(i)?.song ?:return
        val allow=!phone.privateMode && !phone.serverPrivate && !song.local
        val pending=if(videoOnly)null else ahead.take(if(allow)song.id else "")
        stopAttempt()
        requestedVideo=videoOnly
        val version=revision
        index=i
        if(!switching)started=false
        hostedVideo=false
        position=from
        if(!switching)duration=song.seconds*1000L
        wantsPlay=autoplay;loading=autoplay
        if(song.local) {
            load(Route.Local, Uri.fromFile(phone.localFile(song)),from)
            return
        }
        if(!videoId.matches(song.id)) { failed();return }
        if(videoOnly) { fallback(from);return }
        resolvePending=true
        task=scope.launch {
            val prepared=try { pending?.await() } finally { pending?.cancel() }
            val audio=when {
                !allow || phone.privateMode || phone.serverPrivate -> null
                // A completed handoff already tried this source, even if it
                // was unavailable. Move directly to the other providers.
                switching && pending!=null -> prepared
                else -> prepared?:onDevice.recording(song.id)
            }
            if(!isActive || revision!=version)return@launch
            if(audio!=null) {
                recording=audio
                resolvePending=false
                load(Route.Audio,Uri.parse(audio.stream),from)
            } else tryHosted(song,from)
        }
    }
    private suspend fun tryHosted(song:Item,from:Long) {
        val version=revision
        if(!phone.privateMode && !phone.serverPrivate) {
            lookup=scope.async { audioSearch.find(song) }
        }
        val url=runCatching { phone.api.hosted(song.id) { if(revision==version) ticket=it } }.getOrNull()
        if(!currentCoroutineContext().isActive || revision!=version)return
        if(url!=null) {
            resolvePending=false
            load(Route.Hosted,Uri.parse(url),from)
        } else nextSource(from)
    }
    private fun load(source:Route,uri:Uri,from:Long) {
        val song=current ?:return
        route=source
        val meta=MediaMetadata.Builder().setTitle(song.title).setArtist(song.artist)
            .setArtworkUri(song.image.takeIf { it.isNotEmpty() }?.let { Uri.parse(it) }).build()
        val item=MediaItem.Builder().setUri(uri).setMediaId(song.id).setMediaMetadata(meta)
        if(source==Route.Hosted) item.setMimeType(MimeTypes.VIDEO_MP4)
        if(source==Route.Audio) item.setMimeType(when {
            recording?.provider!=Provider.YOUTUBE -> MimeTypes.AUDIO_MPEG
            uri.lastPathSegment?.endsWith(".webm")==true -> MimeTypes.AUDIO_WEBM
            else -> MimeTypes.AUDIO_MP4
        })
        engine.setMediaItem(item.build(),from)
        engine.prepare()
        engine.playWhenReady=wantsPlay
    }
    private suspend fun nextSource(from:Long) {
        val version=revision
        releaseJob()
        resolvePending=true
        loading=wantsPlay
        val matches=lookup?.await()
        if(version!=revision || !currentCoroutineContext().isActive)return
        lookup=null
        if(matches!=null)alternatives=matches
        resolvePending=false
        val match=alternatives.firstOrNull()
        if(match==null) { fallback(from);return }
        alternatives=alternatives.drop(1)
        recording=match
        load(Route.Audio,Uri.parse(match.stream),from)
    }
    fun selectMode(video:Boolean) {
        if(current?.local!=false || video==videoMode)return
        if(route==Route.Hosted && !failure) { requestedVideo=video;hostedVideo=video;return }
        val at=if(route==Route.Audio)engine.currentPosition.coerceAtLeast(0) else position
        pick(index,at,wantsPlay || playing || failure,videoOnly=video,switching=true)
    }
    private fun fallback(from:Long) {
        val id=current?.id ?:return
        stall?.cancel()
        releaseJob()
        if(!videoId.matches(id)) { failed();return }
        recording=null
        alternatives=emptyList()
        route=Route.YouTube
        if(!visible) wantsPlay=false
        ticker?.cancel()
        engine.stop()
        engine.clearMediaItems()
        playing=false
        loading=wantsPlay
        embed=YouTubeSession(id,from,wantsPlay)
    }
    fun embedFailed() {
        if(route!=Route.YouTube) return
        embed?.stop()
        embed=null
        failed()
    }
    fun embedChanged(state:Int,changed:Boolean,ms:Long,length:Long) {
        if(embed==null || failure) return
        if(state==1 && !visible) { pause();return }
        if(length>0) duration=length
        if(state==1 || state==2) position=ms.coerceAtLeast(0)
        if(!changed) return
        when(state) {
            0 -> when {
                repeat==2 -> pick(index)
                canNext -> next()
                else -> { position=duration; pause() }
            }
            1 -> {
                wantsPlay=true
                playing=true
                loading=false
                if(!started) { started=true; current?.let { phone.played(it) } }
            }
            2,5 -> { wantsPlay=false; playing=false; loading=false }
            3 -> { playing=false; loading=wantsPlay }
        }
    }
    private fun failed() { releaseJob(); failure=true; loading=false;playing=false; wantsPlay=false;stall?.cancel() }
    override fun onMediaMetadataChanged(mediaMetadata: MediaMetadata) {
        if(route==Route.Local) embeddedArt=mediaMetadata.artworkData
    }
    override fun onPlayerError(error: PlaybackException) {
        if(route==Route.YouTube) return
        if(route==Route.Hosted || route==Route.Audio) retrySource() else failed()
    }
    private fun retrySource() {
        if(resolvePending)return
        val version=revision
        val source=route
        val active=recording
        task=scope.launch {
            yield()
            if(version!=revision || route!=source || recording!=active)return@launch
            route=null
            recording=null
            ticker?.cancel()
            engine.stop()
            engine.clearMediaItems()
            duration=(current?.seconds?:0)*1000L
            if(active?.provider==Provider.YOUTUBE) {
                val song=current?:return@launch
                resolvePending=true
                loading=wantsPlay
                onDevice.discard(song.id)
                if(isActive && version==revision)tryHosted(song,position)
            } else nextSource(position)
        }
    }
    override fun onIsPlayingChanged(isPlaying:Boolean) {
        if(route==Route.YouTube) return
        playing=isPlaying
        ticker?.cancel()
        if(!isPlaying)return
        if(!started) { started=true;current?.let { phone.played(it) } }
        ticker=scope.launch {
            while(isActive) {
                position=engine.currentPosition.coerceAtLeast(0)
                if(engine.duration>0) duration=engine.duration
                delay(400)
            }
        }
    }
    override fun onPlayWhenReadyChanged(ready:Boolean, reason:Int) {
        if(route==Route.YouTube) return
        if(!resolvePending) wantsPlay=ready
        if(!ready) loading=false
    }
    override fun onPlaybackStateChanged(state:Int) {
        if(route==Route.YouTube) return
        stall?.cancel()
        loading=state==Player.STATE_BUFFERING && wantsPlay
        when(state) {
            Player.STATE_READY -> if(engine.duration>0) {
                if(route==Route.Audio && recording?.provider!=Provider.YOUTUBE && kotlin.math.abs(engine.duration-(current?.seconds?:0)*1000L)>3000L)retrySource()
                else duration=engine.duration
            }
            Player.STATE_BUFFERING -> if(route==Route.Hosted || route==Route.Audio) stall=scope.launch {
                delay(if(route==Route.Audio)8000L else 12000L)
                retrySource()
            }
            Player.STATE_ENDED -> {
                val version=revision
                scope.launch {
                    yield()
                    if(version==revision) when {
                        repeat==2 -> { seek(0);engine.play() }
                        canNext -> next()
                        else -> { position=duration;engine.pause() }
                    }
                }
            }
        }
    }
    fun pause() { departing=null;wantsPlay=false;loading=false;playing=false;embed?.play(false);engine.pause() }
    fun toggle() {
        if(loading || playing || wantsPlay) pause() else resume()
    }
    fun resume() {
        if(current==null || (embed!=null && !visible) || playing) return
        when {
            failure -> pick(index,position,videoOnly=requestedVideo,switching=true)
            resolvePending -> { wantsPlay=true;loading=true }
            embed!=null -> {
                if(duration>0 && position>=duration-150) seek(0)
                wantsPlay=true;loading=true
                embed?.play(true)
            }
            else -> {
                if(engine.playbackState==Player.STATE_ENDED) seek(0)
                wantsPlay=true
                engine.play()
            }
        }
    }
    fun seek(ms:Long) {
        if(resolvePending)return
        position=ms.coerceIn(0,duration.coerceAtLeast(0))
        seekRevision++
        embed?.let { it.seek(position);return }
        engine.seekTo(position)
    }
    fun previous() { if(position>3000 || index<=0) seek(0) else pick(index-1) }
    fun next() { if(canNext) pick((index+1)%queue.size) }
}
