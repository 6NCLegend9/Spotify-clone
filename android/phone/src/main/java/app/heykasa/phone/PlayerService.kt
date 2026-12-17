package app.heykasa.phone

import android.app.PendingIntent
import android.content.Intent
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import androidx.compose.runtime.snapshotFlow
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

// The system must follow the queue, including when the visible video owns playback
// and ExoPlayer has no item. Never expose a signed media URL to a controller.
@androidx.annotation.OptIn(UnstableApi::class)
internal class SessionPlayer(private val phone:Phone):SimpleBasePlayer(Looper.getMainLooper()) {
    private val deck get()=phone.deck
    private var lastSeek=deck.seekRevision

    suspend fun observe() {
        // The framework advances the clock between changes. Only send new state for
        // transport events, explicit seeks, queue edits and metadata changes.
        snapshotFlow {
            listOf(deck.queue,deck.index,deck.repeat,deck.duration,deck.playing,deck.loading,
                deck.failure,deck.route,deck.visible,deck.seekRevision,deck.embeddedArt)
        }.collect { invalidateState() }
    }

    override fun getState():State {
        val commands=Player.Commands.Builder().addAll(
            COMMAND_GET_CURRENT_MEDIA_ITEM,COMMAND_GET_TIMELINE,COMMAND_GET_METADATA,
            COMMAND_GET_AUDIO_ATTRIBUTES,COMMAND_RELEASE)
        val state=State.Builder()
        val entry=deck.queue.getOrNull(deck.index)
            ?:return state.setAvailableCommands(commands.build()).build()
        val available=deck.route!=Route.YouTube || deck.visible
        val seekable=deck.duration>0 && deck.route!=null && !deck.failure
        commands.add(COMMAND_STOP)
        if(available) {
            commands.add(COMMAND_PLAY_PAUSE)
            if(seekable) commands.add(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
            if(deck.index>0 || seekable) commands.add(COMMAND_SEEK_TO_PREVIOUS)
            if(deck.canNext) commands.add(COMMAND_SEEK_TO_NEXT)
        }

        // Include adjacent entries so BasePlayer can dispatch skip actions. A large
        // playlist never needs to cross the process boundary in its entirety.
        val windows=mutableListOf<MediaItemData>()
        val previous=deck.queue.getOrNull(deck.index-1)
        if(previous!=null) windows.add(window(previous,false))
        windows.add(window(entry,true))
        if(deck.canNext) {
            val next=deck.queue[(deck.index+1)%deck.queue.size]
            windows.add(window(next,false,"next/"+next.key))
        }
        if(lastSeek!=deck.seekRevision) {
            lastSeek=deck.seekRevision
            state.setPositionDiscontinuity(DISCONTINUITY_REASON_SEEK,deck.position)
        }
        return state.setAvailableCommands(commands.build())
            .setPlaylist(windows).setCurrentMediaItemIndex(if(previous==null) 0 else 1)
            .setContentPositionMs(deck.position)
            .setPlaybackState(if(deck.loading) STATE_BUFFERING else STATE_READY)
            .setPlayWhenReady(deck.playing || deck.loading,PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .build()
    }

    private fun window(entry:Entry,active:Boolean,uid:String=entry.key):MediaItemData {
        val song=entry.song
        val metadata=MediaMetadata.Builder().setTitle(song.title).setArtist(song.artist)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
        if(active) {
            val cover=deck.embeddedArt
            if(cover!=null) metadata.setArtworkData(cover,MediaMetadata.PICTURE_TYPE_FRONT_COVER)
            else metadata.setArtworkUri(song.image.ifBlank {
                "android.resource://"+phone.app.packageName+"/"+R.drawable.app_icon
            }.toUri())
        }
        val item=MediaItem.Builder().setMediaId(song.id).setMediaMetadata(metadata.build()).build()
        val duration=if(active) deck.duration else song.seconds*1000L
        return MediaItemData.Builder(uid).setMediaItem(item).setMediaMetadata(item.mediaMetadata)
            .setIsSeekable(duration>0).setDurationUs(if(duration>0) duration*1000 else C.TIME_UNSET).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady:Boolean):ListenableFuture<*> {
        if(playWhenReady) deck.resume() else deck.pause()
        return Futures.immediateVoidFuture()
    }
    // The application owns Deck and its engine. Only this session adapter ends here.
    override fun handleRelease():ListenableFuture<*> = Futures.immediateVoidFuture()

    override fun handleStop():ListenableFuture<*> {
        deck.clear()
        return Futures.immediateVoidFuture()
    }
    override fun handleSeek(mediaItemIndex:Int,positionMs:Long,seekCommand:Int):ListenableFuture<*> {
        when(seekCommand) {
            COMMAND_SEEK_TO_NEXT -> deck.next()
            COMMAND_SEEK_TO_PREVIOUS -> deck.previous()
            COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM -> deck.seek(positionMs)
            else -> return Futures.immediateFailedFuture<Unit>(UnsupportedOperationException("Seek command $seekCommand"))
        }
        return Futures.immediateVoidFuture()
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
class PlayerService:MediaSessionService() {
    private val phone get()=(application as Kasa).model
    private var session:MediaSession?=null
    private val binder=Binder()
    private var updates:Job?=null
    private val shuffle=SessionCommand("app.heykasa.phone.SHUFFLE",Bundle.EMPTY)
    private val like=SessionCommand("app.heykasa.phone.LIKE",Bundle.EMPTY)

    private val callbacks=object:MediaSession.Callback {
        override fun onConnect(session:MediaSession,controller:MediaSession.ControllerInfo):MediaSession.ConnectionResult {
            val allowed=MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
                .add(shuffle).add(like).build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(allowed).build()
        }
        override fun onCustomCommand(session:MediaSession,controller:MediaSession.ControllerInfo,
                                     customCommand:SessionCommand,args:Bundle):ListenableFuture<SessionResult> {
            val song=phone.deck.current
            val result=when {
                song==null -> SessionResult.RESULT_ERROR_INVALID_STATE
                customCommand==shuffle -> { phone.deck.shuffle(); SessionResult.RESULT_SUCCESS }
                customCommand==like && !phone.busy -> { phone.like(song); SessionResult.RESULT_SUCCESS }
                else -> SessionResult.RESULT_ERROR_NOT_SUPPORTED
            }
            return Futures.immediateFuture(SessionResult(result))
        }
    }

    private fun buttons(shuffled:Boolean,liked:Boolean)=listOf(
        CommandButton.Builder(if(shuffled) CommandButton.ICON_SHUFFLE_ON else CommandButton.ICON_SHUFFLE_OFF)
            .setDisplayName(if(shuffled) "Turn off shuffle" else "Shuffle")
            .setSessionCommand(shuffle).setSlots(CommandButton.SLOT_OVERFLOW).build(),
        CommandButton.Builder(if(liked) CommandButton.ICON_CHECK_CIRCLE_FILLED else CommandButton.ICON_PLUS_CIRCLE_UNFILLED)
            .setDisplayName(if(liked) "Remove from Liked Songs" else "Add to Liked Songs")
            .setSessionCommand(like).setSlots(CommandButton.SLOT_OVERFLOW).build()
    )

    override fun onCreate() {
        super.onCreate()
        val controls=SessionPlayer(phone)
        val launch=Intent(this,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending=PendingIntent.getActivity(this,0,launch,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val media=MediaSession.Builder(this,controls).setSessionActivity(pending)
            .setCallback(callbacks).setMediaButtonPreferences(buttons(false,false)).build()
        session=media
        // The activity binds directly. Start observing playback even before any
        // external MediaController has connected through onGetSession.
        addSession(media)
        updates=phone.scope.launch {
            launch { controls.observe() }
            snapshotFlow { phone.deck.shuffle to (phone.deck.current?.id in phone.likes) }
                .collect { (shuffled,liked) -> media.setMediaButtonPreferences(buttons(shuffled,liked)) }
        }
    }
    override fun onBind(intent:Intent?):IBinder? = if(intent?.action=="app.heykasa.phone.BIND") binder else super.onBind(intent)
    override fun onGetSession(controllerInfo:MediaSession.ControllerInfo)=session
    override fun onDestroy() {
        updates?.cancel()
        session?.let {
            val player=it.player
            it.release()
            player.release()
        }
        session=null
        super.onDestroy()
    }
}
