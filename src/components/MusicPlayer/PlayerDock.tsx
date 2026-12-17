"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ListMusic, Mic2, PanelRight, Pause, PictureInPicture2, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from "lucide-react";
import type { ButtonHTMLAttributes, TouchEvent } from "react";
import ArtistNameLink from "@/components/ArtistNameLink";
import { useNav } from "@/components/Layout/AppShell";
import type { PlayerDockProps } from "./player.types";
import PlayerTimeline from "./PlayerTimeline";
import SleepTimerButton, { SleepTimerWatcher } from "./SleepTimerButton";
import RemoteButton, { RemoteClock } from "./RemoteButton";
import MediaPresentation from "./MediaPresentation";
import type { MediaPresentationHandle } from "./MediaPresentation";
import styles from "./playerDock.module.css";
import sanitizerStyles from "./youtubeSanitizer.module.css";

const ExpandedPlayer = dynamic(() => import("./ExpandedPlayer"), { ssr: false });
export function PlayerIconButton({ label, active, children, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return <button type="button" aria-label={label} title={label} aria-pressed={active}
    className={`${styles.iconButton} ${active ? styles.active : ""} ${className}`} {...props}>{children}</button>;
}

export function Transport(props: PlayerDockProps) {
  return <div className={styles.transport}>
    <PlayerIconButton label="Shuffle" active={props.shuffle} disabled={props.disabled} onClick={props.onShuffle}><Shuffle size={18} /></PlayerIconButton>
    <PlayerIconButton label="Previous song" disabled={props.disabled} onClick={props.onPrevious}><SkipBack size={21} /></PlayerIconButton>
    <PlayerIconButton label={props.playing ? "Pause" : "Play"} disabled={props.playDisabled ?? props.disabled} onClick={props.onPlayPause} className={styles.playButton}>{props.playing ? <Pause size={23} fill="currentColor" /> : <Play size={23} fill="currentColor" />}</PlayerIconButton>
    <PlayerIconButton label="Next song" disabled={props.nextDisabled ?? props.disabled} onClick={props.onNext}><SkipForward size={21} /></PlayerIconButton>
    <PlayerIconButton label={props.repeatOne ? "Repeat one: turn repeat off" : props.repeat ? "Repeat queue: repeat one song" : "Repeat off: repeat queue"} active={props.repeat} disabled={props.disabled} onClick={props.onRepeat}>{props.repeatOne ? <Repeat1 size={18} /> : <Repeat size={18} />}</PlayerIconButton>
  </div>;
}

export default function PlayerDock(props: PlayerDockProps) {
  const { rightPanelCollapsed, toggleRightPanel } = useNav();
  const [queueOpen, setQueueOpen] = useState(false);
  const presentationRef = useRef<MediaPresentationHandle>(null);
  const closeQueue = useCallback(() => setQueueOpen(false), []);
  const openQueue = useCallback(() => {
    presentationRef.current?.dismiss();
    setQueueOpen(true);
  }, []);
  const openPresentation = () => presentationRef.current?.open();
  const openLyrics = () => presentationRef.current?.showLyrics();
  // The phones' mini player swipes (NowPlaying.kt): up opens the player, sideways skips. Touch only.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const startSwipe = (event: TouchEvent<HTMLDivElement>) => {
    const sheetOpen = document.querySelector('[data-kasa-media-view="drawer"], [data-kasa-media-view="expanded"]');
    swipeStart.current = event.touches.length === 1 && event.currentTarget.querySelector<HTMLElement>(`.${styles.mobile}`)?.offsetParent && !sheetOpen && !(event.target as HTMLElement).closest("input")
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  };
  const endSwipe = (event: TouchEvent<HTMLDivElement>) => {
    const start = swipeStart.current; const touch = event.changedTouches[0]; swipeStart.current = null;
    if (!start || !touch) return;
    const dx = touch.clientX - start.x; const dy = touch.clientY - start.y;
    if (dy < -28 && -dy > Math.abs(dx)) openPresentation();
    else if (Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) && !props.disabled) {
      if (dx < 0) { if (!(props.nextDisabled ?? false)) props.onNext(); } else props.onPrevious();
    }
  };

  useEffect(() => {
    const onPresentationCommand = (event: Event) => {
      const command = (event as CustomEvent<{ command?: string }>).detail?.command;
      if (command === "expand") presentationRef.current?.expand();
      else if (command === "lyrics") presentationRef.current?.showLyrics();
      else if (command === "open") presentationRef.current?.open();
      else if (command === "dismiss") presentationRef.current?.dismiss();
    };
    window.addEventListener("heykasa:media-presentation-command", onPresentationCommand);
    return () => window.removeEventListener("heykasa:media-presentation-command", onPresentationCommand);
  }, []);

  const progress = props.duration > 0
    ? Math.min(100, Math.max(0, (props.position / props.duration) * 100))
    : 0;

  return <>
    <div className={`${styles.dock} ${sanitizerStyles.scope}`} data-testid="player-dock" data-playback-entry-id={props.track.queueEntryId || props.track.id}
      onTouchStart={startSwipe} onTouchEnd={endSwipe} onTouchCancel={() => { swipeStart.current = null; }}>
      <div className={styles.mobileProgress} aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
      <div className={styles.track}>
        <button type="button" aria-label={`Expand player: ${props.track.title}`} onClick={openPresentation} className={styles.trackButton}>
          <img src={props.track.thumbnail || "/icon-192x192.png"} alt="" width={48} height={48} className={styles.artwork}
            onError={(event) => { if (!event.currentTarget.src.endsWith("/icon-192x192.png")) event.currentTarget.src = "/icon-192x192.png"; }} />
        </button>
        <div className={styles.trackText}>
          <strong className={styles.trackTitle}>{props.track.title}</strong>
          <ArtistNameLink track={props.track} className={styles.artistName} />
        </div>
        <div className={styles.favourite}>{props.favourite}</div>
        <div className={styles.pip}><PlayerIconButton label={props.pipLabel} active={props.pipActive} disabled={props.pipDisabled} onClick={props.onPip}><PictureInPicture2 size={18} /></PlayerIconButton></div>
      </div>
      <div className={styles.center}>
        <Transport {...props} />
        <PlayerTimeline position={props.position} duration={props.duration} disabled={props.disabled} onSeek={props.onSeek} />
      </div>
      <div className={styles.tools}>
        {props.onLyrics && <PlayerIconButton label="Show live lyrics" onClick={openLyrics} className={styles.lyricsToggle}><Mic2 size={18} /></PlayerIconButton>}
        <PlayerIconButton label="Queue" onClick={openQueue}><ListMusic size={19} /></PlayerIconButton>
        <SleepTimerButton />
        <RemoteButton />
        <PlayerIconButton label={rightPanelCollapsed ? "Open now playing panel" : "Close now playing panel"} aria-controls="desktop-now-playing" aria-expanded={!rightPanelCollapsed} active={!rightPanelCollapsed} onClick={toggleRightPanel} className={styles.nowPlayingToggle}><PanelRight size={18} /></PlayerIconButton>
        <div className={styles.volume}>{props.qualityControl}{props.volume}</div>
      </div>
      <div className={styles.mobile}>
        <div className={styles.mobileFavourite}>{props.favourite}</div>
        <PlayerIconButton label="Previous song" disabled={props.disabled} onClick={props.onPrevious} className={`${styles.mobileButton} ${styles.mobilePrevious}`}><SkipBack size={20} /></PlayerIconButton>
        <PlayerIconButton label={props.playing ? "Pause" : "Play"} disabled={props.playDisabled ?? props.disabled} onClick={props.onPlayPause} className={`${styles.mobileButton} ${styles.playButton}`}>
          {props.playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
        </PlayerIconButton>
        <PlayerIconButton label="Next song" disabled={props.nextDisabled ?? props.disabled} onClick={props.onNext} className={styles.mobileButton}><SkipForward size={20} /></PlayerIconButton>
        <RemoteButton className={styles.mobileRemote} />
      </div>
    </div>
    <SleepTimerWatcher playing={props.playing} onPause={props.onPlayPause} />
    <RemoteClock id={props.track.id} position={props.position} duration={props.duration} />
    <MediaPresentation ref={presentationRef} {...props} onQueue={openQueue} />
    {queueOpen && <ExpandedPlayer {...props} onClose={closeQueue} />}
  </>;
}
