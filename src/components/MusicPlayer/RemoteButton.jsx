"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSelector, useStore } from "react-redux";
import { usePathname } from "next/navigation";
import toast from "react-hot-toast";
import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import AccessibleDialog from "@/components/AccessibleDialog";
import FeatureIcon from "@/components/FeatureIcon";
import { useJam } from "@/components/Jam/JamProvider";
import useAccountScope from "@/hooks/useAccountScope";
import usePlaybackRequest from "@/hooks/usePlaybackRequest";
import { startYoutubePlayback } from "@/redux/features/playerSlice";
import { hydrateYouTubeTracks } from "@/services/libraryApi";
import { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_PREV_EVENT, DESKTOP_SKIP_EVENT } from "@/utils/jam.mjs";
import { knownDuration } from "@/utils/playlistDuration.mjs";
import { canMoveMusic, playbackTransfer, receivedQueue, remotePosition } from "@/utils/remote.mjs";
import {
  connectRemote, publishPresence, remoteAvailable, remoteClock, remoteDevices, sendRemoteCommand, setRemoteClock, subscribeRemoteDevices, whenRemoteReady,
} from "@/utils/remoteClient.mjs";
import { cleanArtist, cleanTitle, decodeTrackFields } from "@/utils/text";
import styles from "./remote.module.css";

export const useDevices = () => useSyncExternalStore(subscribeRemoteDevices, remoteDevices, () => []);
const HANDOFF_MS = 120_000;
const START_MS = 15_000;
// A sender keeps playing until the target reports it plays the handed-over song (or this expires).
let handoff = null;
// A target reports nothing while a handed-over song starts, so the sender hears only a real start.
let arriving = null;
// This device is in a Jam: the others hide "Play here" and "Move to", which it would ignore.
let inJam = false;

// The player already listens for these (the Windows app's media keys use them).
function control(action) {
  if (action === "next") window.dispatchEvent(new Event(DESKTOP_SKIP_EVENT));
  else if (action === "previous") window.dispatchEvent(new Event(DESKTOP_PREV_EVENT));
  else if (action === "play" || action === "pause") window.dispatchEvent(new CustomEvent(DESKTOP_PLAY_PAUSE_EVENT, { detail: { playing: action === "play" } }));
}

function announce(store) {
  if (arriving) return;
  const { youtubeVideo, isPlaying, localHold, position } = store.getState().player;
  const track = youtubeVideo?.id ? decodeTrackFields(youtubeVideo) : null;
  const clock = track && remoteClock()?.id === track.id ? remoteClock() : null;
  void publishPresence({ playing: Boolean(track && isPlaying && !localHold), track,
    position: clock ? clock.position : track ? position : 0, duration: clock?.duration || knownDuration(track?.duration), jam: inJam });
}

// Sends this device's queue, position and play state to `target`. Returns the send, or null with nothing to send.
function handOver(store, target) {
  const { youtubeQueue, youtubeVideo, isPlaying, localHold, position } = store.getState().player;
  const clock = remoteClock();
  const state = playbackTransfer({ queue: youtubeQueue, current: youtubeVideo,
    position: clock && clock.id === youtubeVideo?.id ? clock.position : position, playing: isPlaying && !localHold });
  if (!state) return null;
  const sent = { target, id: state.queue[state.index], sentAt: Date.now() };
  handoff = state.playing ? sent : null;
  return sendRemoteCommand(target, "transfer", state).then((ok) => { if (!ok && handoff === sent) handoff = null; return ok; });
}

const pull = (device) => sendRemoteCommand(device.deviceId, "pull")
  .then((ok) => { if (!ok) toast.error(`Couldn't reach ${device.name}. Try again.`); return ok; });

function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function Progress({ device, now, className = "" }) {
  if (!device.track || !(device.duration > 0)) return null;
  return <span className={`${styles.meter} ${className}`} aria-hidden="true">
    <span style={{ width: `${Math.min(100, (remotePosition(device, now) / device.duration) * 100)}%` }} />
  </span>;
}

// Mounted in the player dock: its live clock, so a handover starts where this device is now.
export function RemoteClock({ id, position, duration }) {
  useEffect(() => {
    setRemoteClock({ id, position, duration });
    return () => setRemoteClock(null);
  }, [id, position, duration]);
  return null;
}

// Mounted once in the player slot: shares what this device plays, obeys the others, takes and hands
// over playback, and shows the "Playing on …" band when another device plays and this one doesn't.
export function RemoteWatcher() {
  const scope = useAccountScope();
  const store = useStore();
  const jam = useJam();
  const { begin } = usePlaybackRequest("remote");
  const pathname = usePathname();
  const devices = useDevices();
  const [picking, setPicking] = useState(false);
  const trackId = useSelector((state) => state.player.youtubeVideo?.id || "");
  const playing = useSelector((state) => Boolean(state.player.isPlaying && !state.player.localHold && state.player.youtubeVideo?.id));
  const fullScreen = useSelector((state) => state.player.fullScreen === true);
  const [waiting, setWaiting] = useState("");
  const [pulling, setPulling] = useState("");
  const latest = useRef({});
  latest.current = { jam, begin };
  const enabled = scope.status === "authenticated" && remoteAvailable();

  useEffect(() => {
    if (!enabled) return undefined;
    let stop = () => {};
    let closed = false;
    const receive = async (command) => {
      if (command.action !== "transfer" && command.action !== "pull") { control(command.action); return; }
      if (latest.current.jam?.code) return; // a Jam's queue belongs to the Jam
      if (command.action === "pull") { void handOver(store, command.deviceId); return; }
      const isCurrent = latest.current.begin();
      if (!isCurrent) return;
      const handover = receivedQueue(command.state, await hydrateYouTubeTracks(command.state.queue).catch(() => []));
      if (!handover || !isCurrent()) return;
      const { queue, index, startAt } = handover;
      arriving = command.state.playing ? { id: queue[index].id, startAt, until: Date.now() + START_MS } : null;
      setWaiting("");
      store.dispatch(startYoutubePlayback({ queue, index, track: queue[index], queueMode: "collection", autoExtend: false, startAt, playing: command.state.playing }));
      announce(store);
    };
    void connectRemote((command) => void receive(command))
      .then((disconnect) => { if (closed) disconnect(); else { stop = disconnect; whenRemoteReady(() => announce(store)); } });
    const timer = setInterval(() => announce(store), 25_000);
    // A phone coming back from the background shows up on the other devices at once, not at the next tick.
    const onVisible = () => { if (document.visibilityState === "visible") announce(store); };
    document.addEventListener("visibilitychange", onVisible);
    // A handed-over song has started once its clock moves. If it hasn't (autoplay blocked, page hidden), pause and ask for a tap.
    const check = setInterval(() => {
      if (!arriving) return;
      const { youtubeVideo, isPlaying } = store.getState().player;
      const clock = remoteClock();
      const started = youtubeVideo?.id !== arriving.id || (isPlaying && clock?.id === arriving.id && clock.position > arriving.startAt + 0.5);
      if (!started && isPlaying && Date.now() < arriving.until) return;
      arriving = null;
      if (!started) { if (isPlaying) control("pause"); setWaiting(cleanTitle(youtubeVideo.title || "") || "Your music"); }
      announce(store);
    }, 1000);
    return () => { closed = true; arriving = null; clearInterval(timer); clearInterval(check); document.removeEventListener("visibilitychange", onVisible); stop(); };
  }, [enabled, scope.key, store]);

  // Tell the other devices straight away when the song or play state changes.
  const jamCode = jam?.code || "";
  useEffect(() => { inJam = Boolean(jamCode); if (enabled) announce(store); }, [enabled, playing, trackId, jamCode, store]);
  useEffect(() => { if (playing) { setWaiting(""); setPulling(""); } }, [playing]);

  // The sender pauses once the target says it plays the handed-over song.
  useEffect(() => {
    const device = handoff && devices.find((item) => item.deviceId === handoff.target);
    if (!device || device.seenAt < handoff.sentAt) return;
    if (Date.now() - handoff.sentAt > HANDOFF_MS) { toast.error(`${device.name} didn't take over`); handoff = null; return; }
    if (!device.playing || device.track?.id !== handoff.id) return;
    handoff = null;
    if (store.getState().player.isPlaying) control("pause");
    toast(`Playing on ${device.name}`);
  }, [devices, store]);

  const quiet = enabled && !playing && !fullScreen && !jam?.code && !pathname?.startsWith("/jam");
  const elsewhere = quiet ? devices.find((device) => device.playing && device.track) : null;
  const now = useNow(Boolean(elsewhere));
  if (!enabled || fullScreen) return null;
  if (waiting) {
    return <div className={styles.bar} role="status">
      <FeatureIcon name="remote" size={18} className={styles.icon} />
      <p className={styles.text}>{waiting} moved here</p>
      <button type="button" className={styles.action} onClick={() => { setWaiting(""); control("play"); }}>Tap to play here</button>
    </div>;
  }
  if (!elsewhere) {
    // Nothing plays anywhere, but the account is open elsewhere: say so, so the feature is found within seconds of opening both apps.
    if (!quiet || !devices.length || trackId) return null;
    const where = devices.length === 1 ? devices[0].name : `${devices.length} other devices`;
    return <div className={`${styles.bar} ${styles.quiet}`} role="region" aria-label="Also open on another device">
      <FeatureIcon name="remote" size={18} className={styles.icon} />
      <p className={styles.text}>Also open on {where}</p>
      <button type="button" className={styles.action} onClick={() => setPicking(true)} aria-haspopup="dialog">Devices</button>
      <RemoteDialog open={picking} onClose={() => setPicking(false)} />
    </div>;
  }
  const title = cleanTitle(elsewhere.track.title);
  const busy = pulling === elsewhere.deviceId;
  return <div className={styles.bar} role="region" aria-label="Playing on another device">
    <FeatureIcon name="remote" size={18} className={styles.icon} />
    <p className={styles.text}>Playing on {elsewhere.name} · {title}</p>
    {canMoveMusic(elsewhere) && <button type="button" className={styles.action} disabled={busy} aria-label={busy ? undefined : `Play here: ${title}, now on ${elsewhere.name}`}
      onClick={() => { setPulling(elsewhere.deviceId); void pull(elsewhere).then((ok) => setTimeout(() => setPulling(""), ok ? 10_000 : 0)); }}>
      {busy ? "Moving…" : "Play here"}</button>}
    <Progress device={elsewhere} now={now} />
  </div>;
}

export default function RemoteButton({ className = "" }) {
  const scope = useAccountScope();
  const [open, setOpen] = useState(false);
  const devices = useDevices();
  if (scope.status !== "authenticated" || !remoteAvailable()) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} title="Your devices"
      aria-label={devices.length ? `Your devices: ${devices.length} other ${devices.length === 1 ? "device" : "devices"}` : "Your devices"}
      className={`icon-btn h-11 w-11 ${devices.length ? "text-[var(--accent)]" : ""} ${className}`}><FeatureIcon name="remote" size={19} /></button>
    <RemoteDialog open={open} onClose={() => setOpen(false)} />
  </>;
}

// The device picker: control another device, move this one's music there, or take its music here.
export function RemoteDialog({ open, onClose }) {
  const store = useStore();
  const jam = useJam();
  const hasTrack = useSelector((state) => Boolean(state.player.youtubeVideo?.id));
  const devices = useDevices();
  const now = useNow(open);
  const command = (device, action) => void sendRemoteCommand(device.deviceId, action);
  const canMove = !jam?.code;
  const moveTo = (device) => {
    const sent = handOver(store, device.deviceId);
    if (!sent) return;
    onClose();
    void sent.then((ok) => (ok ? toast(`Moving to ${device.name}`) : toast.error(`Couldn't reach ${device.name}. Try again.`)));
  };
  return <AccessibleDialog open={open} onClose={onClose} titleId="remote-title" panelClassName="w-full max-w-md rounded-xl bg-[var(--navy-panel)] p-5 text-white shadow-2xl sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="remote-title" className="font-[family-name:var(--font-righteous)] text-2xl font-bold">Your devices</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="icon-btn h-11 w-11"><X size="1em" /></button>
      </div>
      {!devices.length && <p role="status" className="text-sm leading-6 text-[var(--muted)]">Open HeyKasa on another phone, computer or browser with the same account. It will show up here so you can control it or move your music to it. That usually takes a few seconds.</p>}
      <ul className="space-y-3">{devices.map((device) => <li key={device.deviceId} className="rounded-lg bg-[var(--navy-raised)] p-3">
        <p className="text-sm font-semibold">{device.name}</p>
        <p className="mt-1 truncate text-xs text-[var(--muted)]">{device.track ? `${device.playing ? "Playing" : "Paused"}: ${cleanTitle(device.track.title)} · ${cleanArtist(device.track.channel)}` : "Nothing playing"}</p>
        <Progress device={device} now={now} className="mt-2 text-[var(--accent)]" />
        {device.track && <div className="mt-2 flex gap-1" role="group" aria-label={`Control ${device.name}`}>
          <button type="button" onClick={() => command(device, "previous")} aria-label={`Previous song on ${device.name}`} className="icon-btn h-11 w-11"><SkipBack size="1.1em" /></button>
          <button type="button" onClick={() => command(device, device.playing ? "pause" : "play")} aria-label={`${device.playing ? "Pause" : "Play"} on ${device.name}`} className="icon-btn h-11 w-11">{device.playing ? <Pause size="1.1em" fill="currentColor" /> : <Play size="1.1em" fill="currentColor" />}</button>
          <button type="button" onClick={() => command(device, "next")} aria-label={`Next song on ${device.name}`} className="icon-btn h-11 w-11"><SkipForward size="1.1em" /></button>
        </div>}
        {canMove && !canMoveMusic(device) && <p className="mt-2 text-xs leading-5 text-[var(--muted)]">{device.name} is in a Jam. Leave the Jam there to move the music.</p>}
        {canMove && canMoveMusic(device) && (hasTrack || (device.playing && device.track)) && <div className="mt-2 flex flex-wrap gap-2">
          {device.playing && device.track && <button type="button" onClick={() => { onClose(); void pull(device); }} className="btn-primary min-h-11 px-4 text-sm"
            aria-label={`Play here: move ${cleanTitle(device.track.title)} from ${device.name} to this device`}>Play here</button>}
          {hasTrack && <button type="button" onClick={() => moveTo(device)} className="btn-ghost min-h-11 rounded-full px-4 text-sm">Move to {device.name}</button>}
        </div>}
      </li>)}</ul>
    </AccessibleDialog>;
}
