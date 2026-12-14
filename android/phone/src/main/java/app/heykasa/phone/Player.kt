package app.heykasa.phone

import android.app.Application
import android.app.PendingIntent
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import android.net.Uri
import androidx.compose.runtime.*
import androidx.media3.common.*
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import kotlinx.coroutines.*
import java.io.File
import java.util.UUID

class Kasa: Application() {
    val model by lazy { Phone(this) }
}

data class Entry(val song:Item,val key:String=UUID.randomUUID().toString())
enum class Route { Hosted, YouTube, Local }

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
    var playing by mutableStateOf(false)
    var loading by mutableStateOf(false)
    var failure by mutableStateOf(false)
    var position by mutableLongStateOf(0)
    var duration by mutableLongStateOf(0)
    var route by mutableStateOf<Route?>(null)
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
        if(current?.id==id) { clear();return }
        queue.indices.reversed().filter { queue[it].song.id==id }.forEach { remove(it) }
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
        releaseJob()
        resolvePending=false
        wantsPlay=false
        embed=null
        engine.stop()
        engine.clearMediaItems()
        route=null
        playing=false;loading=false;failure=false
    }
    fun clear() {
        stopAttempt()
        timer(0);queue=emptyList();natural=emptyList();index=-1;expanded=false
    }
    fun restore(s:Item,from:Long) {
        if(!s.local || current!=null)return
        natural=listOf(Entry(s))
        queue=natural
        pick(0,from.coerceAtLeast(0),false)
    }
    fun pick(i:Int,from:Long=0,autoplay:Boolean=true) {
        val song=queue.getOrNull(i)?.song ?:return
        stopAttempt()
        val version=revision
        index=i
        started=false; position=from; duration=song.seconds*1000L
        wantsPlay=autoplay;loading=autoplay
        if(song.local) {
            load(Route.Local, Uri.fromFile(phone.localFile(song)),from)
            return
        }
        if(!videoId.matches(song.id)) { failed();return }
        resolvePending=true
        task=scope.launch {
            val url=runCatching { phone.api.hosted(song.id) { if(revision==version) ticket=it } }.getOrNull()
            if(!isActive || revision!=version)return@launch
            resolvePending=false
            if(url!=null) load(Route.Hosted,Uri.parse(url),from) else fallback(from)
        }
    }
    private fun load(source:Route,uri:Uri,from:Long) {
        val song=current ?:return
        route=source
        val meta=MediaMetadata.Builder().setTitle(song.title).setArtist(song.artist)
            .setArtworkUri(song.image.takeIf { it.isNotEmpty() }?.let { Uri.parse(it) }).build()
        val item=MediaItem.Builder().setUri(uri).setMediaId(song.id).setMediaMetadata(meta)
        if(source==Route.Hosted) item.setMimeType(MimeTypes.VIDEO_MP4)
        engine.setMediaItem(item.build(),from)
        engine.prepare()
        engine.playWhenReady=wantsPlay
    }
    private fun fallback(from:Long) {
        val id=current?.id ?:return
        stall?.cancel()
        releaseJob()
        if(!videoId.matches(id)) { failed();return }
        route=Route.YouTube
        ticker?.cancel()
        engine.stop()
        engine.clearMediaItems()
        playing=false
        loading=wantsPlay
        embed=YouTubeSession(id,from,wantsPlay)
    }
    fun embedFailed() {
        if(route!=Route.YouTube) return
        embed=null
        failed()
    }
    fun embedChanged(state:Int,changed:Boolean,ms:Long,length:Long) {
        if(embed==null || failure) return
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
    override fun onPlayerError(error: PlaybackException) {
        if(route==Route.YouTube) return
        val from=position
        if(route==Route.Hosted) {
            val version=revision
            scope.launch { yield(); if(version==revision && route==Route.Hosted) fallback(from) }
        } else failed()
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
            Player.STATE_READY -> if(engine.duration>0) duration=engine.duration
            Player.STATE_BUFFERING -> if(route==Route.Hosted) stall=scope.launch { delay(12000);fallback(position) }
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
    fun pause() { wantsPlay=false;loading=false;playing=false;embed?.play(false);engine.pause() }
    fun toggle() {
        when {
            failure -> pick(index,position)
            loading || playing || wantsPlay -> pause()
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
        embed?.let { it.seek(position);return }
        engine.seekTo(position)
    }
    fun previous() { if(position>3000 || index<=0) seek(0) else pick(index-1) }
    fun next() { if(canNext) pick((index+1)%queue.size) }
}

class PlayerService: MediaSessionService() {
    private var session:MediaSession?=null
    private val binder=Binder()
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    override fun onCreate() {
        super.onCreate()
        val deck=(application as Kasa).model.deck
        val controls=object:ForwardingPlayer(deck.engine) {
            override fun getAvailableCommands()=super.getAvailableCommands().buildUpon()
                .add(Player.COMMAND_SEEK_TO_NEXT).add(Player.COMMAND_SEEK_TO_PREVIOUS)
                .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM).add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build()
            override fun isCommandAvailable(command:Int)=availableCommands.contains(command)
            override fun seekToNext()=deck.next()
            override fun seekToNextMediaItem()=deck.next()
            override fun seekToPrevious()=deck.previous()
            override fun seekToPreviousMediaItem()=deck.previous()
        }
        val launch=Intent(this,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending=PendingIntent.getActivity(this,0,launch,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        session=MediaSession.Builder(this,controls).setSessionActivity(pending).build()
    }
    override fun onBind(intent: Intent?): IBinder? = if(intent?.action=="app.heykasa.phone.BIND") binder else super.onBind(intent)
    override fun onGetSession(controllerInfo:MediaSession.ControllerInfo) = session
    override fun onDestroy() { session?.release();session=null;super.onDestroy() }
}
