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

/**
 * Mirrors the website's YouTube player in the system media card (notification shade and
 * lock screen). It plays nothing itself: the card's buttons are sent back to the page as
 * "play-pause", "skip" and "prev", the same commands the Windows app uses.
 */
final class WebMirrorPlayer extends SimpleBasePlayer {
    private static final Commands COMMANDS = new Commands.Builder().addAll(
        COMMAND_PLAY_PAUSE, COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_PREVIOUS,
        COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_METADATA, COMMAND_GET_TIMELINE).build();
    private final Consumer<String> command;
    private State state = new State.Builder().setAvailableCommands(COMMANDS).build();
    private boolean hasTrack;

    WebMirrorPlayer(Looper looper, Consumer<String> command) {
        super(looper);
        this.command = command;
    }

    void update(boolean hasTrack, boolean playing, String title, String artist, String artwork, long durationMs, long positionMs) {
        this.hasTrack = hasTrack;
        if (!hasTrack) {
            state = new State.Builder().setAvailableCommands(COMMANDS).build();
            invalidateState();
            return;
        }
        MediaMetadata metadata = new MediaMetadata.Builder().setTitle(title).setArtist(artist)
            .setArtworkUri(artwork.startsWith("https://") ? Uri.parse(artwork) : null).build();
        MediaItem item = new MediaItem.Builder().setMediaId(title + "\u0000" + artist).setMediaMetadata(metadata).build();
        state = new State.Builder()
            .setAvailableCommands(COMMANDS)
            .setPlaylist(ImmutableList.of(new MediaItemData.Builder(item.mediaId).setMediaItem(item)
                .setDurationUs(durationMs > 0 ? durationMs * 1000 : C.TIME_UNSET).build()))
            .setPlaybackState(Player.STATE_READY)
            .setPlayWhenReady(playing, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setContentPositionMs(playing ? PositionSupplier.getExtrapolating(Math.max(0, positionMs), 1f)
                : PositionSupplier.getConstant(Math.max(0, positionMs)))
            .build();
        invalidateState();
    }

    boolean hasTrack() { return hasTrack; }
    boolean isPlayingNow() { return hasTrack() && state.playWhenReady; }

    @Override protected State getState() { return state; }

    @Override protected ListenableFuture<?> handleSetPlayWhenReady(boolean playWhenReady) {
        if (playWhenReady != state.playWhenReady) command.accept("play-pause");
        return Futures.immediateVoidFuture();
    }

    @Override protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
        if (seekCommand == COMMAND_SEEK_TO_NEXT || seekCommand == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) command.accept("skip");
        else if (seekCommand == COMMAND_SEEK_TO_PREVIOUS || seekCommand == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) command.accept("prev");
        return Futures.immediateVoidFuture();
    }
}
