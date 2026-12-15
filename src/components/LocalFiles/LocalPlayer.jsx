"use client";

import { useEffect } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Music, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { playPause } from "@/redux/features/playerSlice";
import { bandsForPreset } from "@/utils/eqPresets";
import { formatDuration } from "@/utils/trackDuration.mjs";
import { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_PREV_EVENT, DESKTOP_SKIP_EVENT } from "@/utils/jam.mjs";
import { desktopEventOwner } from "@/utils/playbackOwner.mjs";
import { applyEqualizer, canSkipLocalFile, isLocalActive, onBeforePlay, release, setVolume, step, toggle, useLocalPlayer } from "./localPlayerStore";
import remote from "@/components/MusicPlayer/remote.module.css";
import styles from "./localPlayer.module.css";

// Mounted once in the player slot: keeps "Your files" playing on every page, feeds the Settings
// equalizer and master volume to the engine, and never lets a file and a YouTube song play together.
export default function LocalPlayer() {
  const dispatch = useDispatch();
  const store = useStore();
  const eqPreset = useSelector((state) => state.settings.eqPreset);
  const eqBands = useSelector((state) => state.settings.eqBands);
  const masterVolume = useSelector((state) => state.settings.masterVolume);
  const youtubePlaying = useSelector((state) => state.player.isPlaying);
  const fullScreen = useSelector((state) => state.player.fullScreen === true);
  const current = useLocalPlayer((state) => state.files.find((file) => file.id === state.currentId) || null);
  const playing = useLocalPlayer((state) => state.playing);
  const canSkip = useLocalPlayer(canSkipLocalFile);
  const position = useLocalPlayer((state) => state.position);
  const duration = useLocalPlayer((state) => state.duration);
  const onFilesPage = usePathname() === "/library/files";

  useEffect(() => { applyEqualizer(bandsForPreset(eqPreset, eqBands)); }, [eqPreset, eqBands]);
  useEffect(() => { setVolume(masterVolume); }, [masterVolume]);
  // A YouTube song started: your files stop, so the two never play over each other.
  useEffect(() => { if (youtubePlaying) release(); }, [youtubePlaying]);
  useEffect(() => {
    onBeforePlay(() => { if (store.getState().player.isPlaying) dispatch(playPause(false)); });
    return () => onBeforePlay(() => {});
  }, [dispatch, store]);
  // Media keys, tray, thumbar and mini player (the Windows app) send these; YouTubePlayer ignores
  // them while a file owns playback, so the two never both answer one key.
  useEffect(() => {
    const owned = (event) => desktopEventOwner(event, { localActive: isLocalActive() }) === "local";
    const playPauseKey = (event) => { if (owned(event)) toggle(); };
    const skip = (event) => { if (owned(event)) step(1); };
    const prev = (event) => { if (owned(event)) step(-1); };
    window.addEventListener(DESKTOP_PLAY_PAUSE_EVENT, playPauseKey);
    window.addEventListener(DESKTOP_SKIP_EVENT, skip);
    window.addEventListener(DESKTOP_PREV_EVENT, prev);
    return () => {
      window.removeEventListener(DESKTOP_PLAY_PAUSE_EVENT, playPauseKey);
      window.removeEventListener(DESKTOP_SKIP_EVENT, skip);
      window.removeEventListener(DESKTOP_PREV_EVENT, prev);
    };
  }, []);

  // The files page shows its own now-playing row; elsewhere this band sits on the dock like Remote's.
  if (!current || onFilesPage || fullScreen) return null;
  const time = formatDuration(position) === "—" ? "0:00" : formatDuration(position);
  return (
    <div className={`${remote.bar} ${styles.bar}`} role="region" aria-label="Playing from your files">
      {current.artwork ? <img src={current.artwork} alt="" className={styles.art} /> : <Music size={18} aria-hidden="true" className={remote.icon} />}
      <Link href="/library/files" className={`${remote.text} ${styles.title}`}>
        <span className="font-bold">{current.title}</span>
        {current.artist ? <span> · {current.artist}</span> : null}
      </Link>
      <span className={styles.time}>{time} / {formatDuration(duration)}</span>
      <button type="button" className={styles.control} aria-label="Previous" title="Previous" onClick={() => step(-1)}><SkipBack size={16} /></button>
      <button type="button" className={styles.control} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} onClick={() => toggle(current.id)}>
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <button type="button" className={styles.control} aria-label="Next" title="Next" disabled={!canSkip} onClick={() => step(1)}><SkipForward size={16} /></button>
      <span className={remote.meter} aria-hidden="true"><span style={{ width: `${duration ? (position / duration) * 100 : 0}%` }} /></span>
    </div>
  );
}
