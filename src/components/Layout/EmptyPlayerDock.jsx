"use client";

import { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { AudioLines, Play, Shuffle, SkipBack, SkipForward } from "lucide-react";
import { setQueueShuffle } from "@/redux/features/playerSlice";
import { cleanArtist, cleanTitle } from "@/utils/text";
import { formatDuration } from "@/utils/trackDuration.mjs";
import { playSelects, SelectsList } from "../Homepage/FeaturedMix";
import PlayerVolume from "../MusicPlayer/PlayerVolume";
import MediaImage from "../MediaImage";

export default function EmptyPlayerDock({ tracks }) {
  const dispatch = useDispatch();
  const shuffle = useSelector(state => state.player.shuffleEnabled);
  const [selection, setSelection] = useState(null);
  const index = Math.max(0, tracks?.findIndex(track => track.id === selection) ?? 0);
  const track = tracks?.[index];
  const step = delta => setSelection(tracks[(index + delta + tracks.length) % tracks.length].id);
  const title = track ? cleanTitle(track.title || track.name) : "Ready to play";

  return (
    <div className="empty-player-dock" aria-label="Player">
      <div className="preview-song">
        <div className="preview-cover">
          {track ? <MediaImage src={track.thumbnail} alt="" size="hq" /> : <AudioLines size={26} />}
        </div>
        <div className="min-w-0" aria-live="polite">
          <strong className="block truncate" title={title}>{title}</strong>
          <span className="block truncate">{track ? cleanArtist(track.channel) : "Choose a song"}</span>
        </div>
      </div>
      <div className="empty-player-center">
        <div className="preview-transport">
          <button type="button" aria-label="Shuffle" title="Shuffle" aria-pressed={shuffle}
            onClick={() => dispatch(setQueueShuffle(!shuffle))}><Shuffle size={17} /></button>
          <button type="button" aria-label="Previous song" disabled={!(tracks?.length > 1)} onClick={() => step(-1)}><SkipBack size={19} fill="currentColor" /></button>
          <button type="button" aria-label="Play" disabled={!track} className="preview-play"
            onClick={() => playSelects(dispatch, tracks, index)}><Play size={20} fill="currentColor" /></button>
          <button type="button" aria-label="Next song" disabled={!(tracks?.length > 1)} onClick={() => step(1)}><SkipForward size={19} fill="currentColor" /></button>
          {track ? <SelectsList tracks={tracks} className="preview-list" /> : <span />}
        </div>
        <div className="preview-time"><span>0:00</span><span /><span>{track ? formatDuration(track.duration) : "0:00"}</span></div>
      </div>
      <div className="preview-volume"><PlayerVolume /></div>
    </div>
  );
}
