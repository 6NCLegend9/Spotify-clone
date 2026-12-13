"use client";

import { useRef, useState } from "react";
import { AudioLines, ListMusic, Pause, Play, X } from "lucide-react";
import { useDispatch, useSelector } from "react-redux";
import MediaImage from "@/components/MediaImage";
import { cleanArtist, cleanTitle } from "@/utils/text";
import { formatDuration } from "@/utils/trackDuration.mjs";
import { playHomeTracks } from "@/utils/playHome";
import { DESKTOP_PLAY_PAUSE_EVENT } from "@/utils/jam.mjs";

function mixId(tracks) {
  return "kasa-selects-" + tracks[0].id;
}

export function playSelects(dispatch, tracks, index) {
  playHomeTracks(dispatch, tracks, index, {
    queueMode: "collection",
    context: { type: "radio", id: mixId(tracks), name: "Kasa Selects" },
  });
}

export function SelectsList({ tracks, className = "" }) {
  const dialog = useRef(null);
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={"selects-list " + className} onClick={() => {
      setOpen(true);
      dialog.current.showModal();
    }} aria-label="View Kasa Selects tracklist" title="View tracklist" aria-haspopup="dialog">
      <ListMusic size={20} aria-hidden="true" />
    </button>
    <dialog className="selects-dialog" ref={dialog} aria-label="Kasa Selects tracklist"
      onClose={() => setOpen(false)} onClick={(event) => {
        if (event.target === dialog.current) dialog.current.close();
      }}>
      <div className="selects-dialog-head">
        <h2>Kasa Selects</h2>
        <button type="button" onClick={() => dialog.current.close()} aria-label="Close tracklist"><X size={21} /></button>
      </div>
      {open && <ol>
        {tracks.map((track, index) => (
          <li key={track.id}>
            <button type="button" onClick={() => {
              dialog.current.close();
              playSelects(dispatch, tracks, index);
            }}>
              <MediaImage src={track.thumbnail} alt="" size="hq" />
              <span>
                <strong>{cleanTitle(track.title || track.name)}</strong>
                <small>{cleanArtist(track.channel)}</small>
              </span>
              <span>{formatDuration(track.duration)}</span>
              <Play aria-hidden="true" size={16} fill="currentColor" />
            </button>
          </li>
        ))}
      </ol>}
    </dialog>
  </>;
}

export default function FeaturedMix({ tracks }) {
  const dispatch = useDispatch();
  const selected = useSelector(({ player }) => player.playbackContext?.id === mixId(tracks));
  const playing = useSelector(({ player }) => player.isPlaying && !player.localHold);
  const Control = selected && playing ? Pause : Play;
  const toggle = () => {
    if (!selected) return playSelects(dispatch, tracks, 0);
    window.dispatchEvent(new CustomEvent(DESKTOP_PLAY_PAUSE_EVENT, { detail: { playing: !playing } }));
  };
  const artists = [...new Set(tracks.map(track => cleanArtist(track.channel)).filter(Boolean))];
  return (
    <section aria-label="Featured mix" className="selects">
      <div className="selects-copy">
        <div className="selects-label"><AudioLines size={21} aria-hidden="true" /> Featured mix</div>
        <h2>Kasa Selects</h2>
        <p>{artists.length ? "With " + artists.slice(0, 3).join(", ") + (artists.length > 3 ? " and more" : "") : tracks.length + " songs"}</p>
        <div className="selects-actions">
          <button type="button" className="selects-play" onClick={toggle}>
            <Control size={17} fill="currentColor" aria-hidden="true" />
            {selected ? (playing ? "Pause" : "Resume") : "Play mix"}
          </button>
          <SelectsList tracks={tracks} />
        </div>
      </div>
    </section>
  );
}
