package app.haykasa.android;

import android.net.Uri;
import android.os.Looper;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.SimpleBasePlayer;
import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import java.util.function.Consumer;
import org.json.JSONObject;

/**
 * Mirrors the website's YouTube player in the system media card (notification shade and
 * lock screen). It plays nothing itself: the card's buttons are sent back to the page as
 * "play", "pause", "skip" and "prev"; MainActivity decides which may run.
 */
@androidx.media3.common.util.UnstableApi
final class WebMirrorPlayer extends SimpleBasePlayer {
    private static final Commands EMPTY = new Commands.Builder().build();
    // Replaced on every update, so a recreated Activity's callback is the one the card uses.
    private Consumer<String> command = name -> {};
    private State state = new State.Builder().setAvailableCommands(EMPTY).build();
    private boolean hasTrack;

    WebMirrorPlayer(Looper looper) { super(looper); }

    void update(JSONObject now, Consumer<String> command) {
        this.command = command;
        hasTrack = now.optBoolean("hasTrack");
        if (!hasTrack) {
            state = new State.Builder().setAvailableCommands(EMPTY).build();
            invalidateState();
            return;
        }
        boolean playing = now.optBoolean("playing"), buffering = now.optBoolean("buffering");
        long durationMs = now.optLong("durationMs"), positionMs = Math.max(0, now.optLong("positionMs"));
        String title = now.optString("title"), artist = now.optString("artist"), artwork = now.optString("artwork");
        Commands.Builder commands = new Commands.Builder().addAll(COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_METADATA, COMMAND_GET_TIMELINE);
        if (now.optBoolean("canPlay")) commands.add(COMMAND_PLAY_PAUSE); // Jam guests get no Pause, as in the app
        if (now.optBoolean("canSkip")) commands.add(COMMAND_SEEK_TO_NEXT);
        if (now.optBoolean("canPrev")) commands.add(COMMAND_SEEK_TO_PREVIOUS);
        MediaMetadata metadata = new MediaMetadata.Builder().setTitle(title).setArtist(artist)
            .setArtworkUri(artwork.startsWith("https://") ? Uri.parse(artwork) : null).build();
        MediaItem item = new MediaItem.Builder().setMediaId(title + "\u0000" + artist).setMediaMetadata(metadata).build();
        state = new State.Builder()
            .setAvailableCommands(commands.build())
            .setPlaylist(ImmutableList.of(new MediaItemData.Builder(item.mediaId).setMediaItem(item)
                .setDurationUs(durationMs > 0 ? durationMs * 1000 : C.TIME_UNSET).build()))
            .setPlaybackState(buffering ? Player.STATE_BUFFERING : Player.STATE_READY)
            .setPlayWhenReady(playing, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setContentPositionMs(playing && !buffering ? PositionSupplier.getExtrapolating(positionMs, 1f) : PositionSupplier.getConstant(positionMs))
            .build();
        invalidateState();
    }

    void pauseHere() {
        if (!hasTrack || !state.playWhenReady) return;
        state = state.buildUpon().setPlayWhenReady(false, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setPlaybackState(Player.STATE_READY).setContentPositionMs(getContentPosition()).build();
        invalidateState();
    }

    boolean hasTrack() { return hasTrack; }
    boolean isPlayingNow() { return hasTrack && state.playWhenReady; }

    @Override protected State getState() { return state; }

    @Override protected ListenableFuture<?> handleSetPlayWhenReady(boolean playWhenReady) {
        command.accept(playWhenReady ? "play" : "pause");
        return Futures.immediateVoidFuture();
    }

    @Override protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
        if (seekCommand == COMMAND_SEEK_TO_NEXT || seekCommand == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) command.accept("skip");
        else if (seekCommand == COMMAND_SEEK_TO_PREVIOUS || seekCommand == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) command.accept("prev");
        return Futures.immediateVoidFuture();
    }
}
