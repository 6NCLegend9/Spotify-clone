"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSelector, useStore } from "react-redux";
import { usePathname } from "next/navigation";
import toast from "react-hot-toast";
import { Pause, Play, SkipBack, SkipForward, Volume2, X } from "lucide-react";
import AccessibleDialog from "@/components/AccessibleDialog";
import FeatureIcon from "@/components/FeatureIcon";
import MediaImage from "@/components/MediaImage";
import { useJam } from "@/components/Jam/JamProvider";
import useAccountScope from "@/hooks/useAccountScope";
import usePlaybackRequest from "@/hooks/usePlaybackRequest";
import { addToQueue, appendToQueue, playNextToQueue, startYoutubePlayback } from "@/redux/features/playerSlice";
import { updateSetting } from "@/redux/features/settingsSlice";
import { hydrateYouTubeTracks } from "@/services/libraryApi";
import { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_PREV_EVENT, DESKTOP_SKIP_EVENT, JAM_REMOTE_SEEK_EVENT } from "@/utils/jam.mjs";
import { controlTarget, setControlSender, setControlTarget, subscribeControlTarget } from "@/utils/remoteControl.mjs";
import { knownDuration } from "@/utils/playlistDuration.mjs";
import { canMoveMusic, playbackTransfer, receivedQueue, remotePosition } from "@/utils/remote.mjs";
import {
  connectRemote, publishPresence, remoteAvailable, remoteClock, remoteDevices, sendRemoteCommand, setRemoteClock, subscribeRemoteDevices, whenRemoteReady,
} from "@/utils/remoteClient.mjs";
import { cleanArtist, cleanTitle, decodeTrackFields } from "@/utils/text";
import styles from "./remote.module.css";

export const useDevices = () => useSyncExternalStore(subscribeRemoteDevices, remoteDevices, () => []);
export const useControlTarget = () => useSyncExternalStore(subscribeControlTarget, controlTarget, () => "");

// Steer `device` from here: this device stops its own sound, and songs started or queued here go there.
export function controlDevice(store, device) {
  if (store.getState().player.isPlaying) control("pause");
  setControlTarget(device.deviceId);
}

const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const fmt = (value) => { const total = Math.max(0, Math.floor(value || 0)); return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`; };

// Covers the player while this device controls another one: that device's song, its clock, and its controls.
function ControllerDock({ device, store }) {
  const now = useNow(true);
  const [seekTo, setSeekTo] = useState(null);
  const [volume, setVolume] = useState(null);
  const send = (action, extra) => void sendRemoteCommand(device.deviceId, action, extra).then((ok) => { if (!ok) toast.error(`Couldn't reach ${device.name}. Try again.`); });
  const track = device.track;
  const title = track ? cleanTitle(track.title) : "Nothing playing";
  const position = seekTo ?? remotePosition(device, now);
  const shownVolume = volume ?? device.volume ?? 100;
  const playHere = () => { setControlTarget(""); void pull(device); };
  // The slider shows the dragged value until the device reports it back.
  const commitSeek = () => { if (seekTo === null) return; send("seek", { position: seekTo }); setTimeout(() => setSeekTo(null), 1500); };
  const commitVolume = () => { if (volume === null) return; send("volume", { volume }); setTimeout(() => setVolume(null), 1500); };
  return <>
    <div className={styles.bar} role="region" aria-label={`Controlling ${device.name}`}>
      <FeatureIcon name="remote" size={18} className={styles.icon} />
      <p className={styles.text}>Playing on {device.name}</p>
      {track && canMoveMusic(device) && <button type="button" className={styles.action} onClick={playHere}>Play here</button>}
      <button type="button" className={styles.close} onClick={() => setControlTarget("")} aria-label={`Stop controlling ${device.name}`}><X size={18} /></button>
    </div>
    <div className={styles.dock} data-testid="remote-controller">
      <div className={styles.now}>
        {track?.thumbnail ? <MediaImage src={track.thumbnail} alt="" size="mq" className={styles.art} /> : <span className={styles.art} aria-hidden="true" />}
        <div className="min-w-0"><p className={styles.title}>{title}</p>{track && <p className={styles.artist}>{cleanArtist(track.channel)}</p>}</div>
      </div>
      <div className={styles.transport}>
        <div className={styles.buttons} role="group" aria-label={`Control ${device.name}`}>
          <button type="button" className="icon-btn h-11 w-11" disabled={!track} onClick={() => send("previous")} aria-label={`Previous song on ${device.name}`}><SkipBack size="1.1em" /></button>
          <button type="button" className={styles.play} disabled={!track} onClick={() => send(device.playing ? "pause" : "play")} aria-label={`${device.playing ? "Pause" : "Play"} on ${device.name}`}>
            {device.playing ? <Pause size="1.2em" fill="currentColor" /> : <Play size="1.2em" fill="currentColor" />}</button>
          <button type="button" className="icon-btn h-11 w-11" disabled={!track} onClick={() => send("next")} aria-label={`Next song on ${device.name}`}><SkipForward size="1.1em" /></button>
        </div>
        {track && device.duration > 0 && <div className={styles.seek}>
          <span>{fmt(position)}</span>
          <input type="range" min={0} max={device.duration} step={1} value={Math.min(device.duration, position)} aria-label={`Seek on ${device.name}`}
            onChange={(event) => setSeekTo(Number(event.target.value))} onPointerUp={commitSeek} onKeyUp={(event) => { if (SLIDER_KEYS.has(event.key)) commitSeek(); }} />
          <span>{fmt(device.duration)}</span>
        </div>}
      </div>
      <label className={styles.volume}>
        <Volume2 size={18} aria-hidden="true" />
        <input type="range" min={0} max={100} step={1} value={shownVolume} aria-label={`Volume on ${device.name}`}
          onChange={(event) => setVolume(Number(event.target.value))} onPointerUp={commitVolume} onKeyUp={(event) => { if (SLIDER_KEYS.has(event.key)) commitVolume(); }} />
      </label>
    </div>
  </>;
}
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

// Actions done on another device's orders: the control middleware lets them through, so two devices can't bounce them back and forth.
const fromRemote = (action) => ({ ...action, meta: { ...action.meta, remote: true } });

// What this device plays next, so a controller can show it.
function upcomingIds({ youtubeQueue, youtubeVideo }) {
  const queue = Array.isArray(youtubeQueue) ? youtubeQueue : [];
  const at = queue.findIndex((track) => (youtubeVideo?.queueEntryId ? track.queueEntryId === youtubeVideo.queueEntryId : track.id === youtubeVideo?.id));
  return at < 0 ? [] : queue.slice(at + 1).map((track) => track?.id).filter(Boolean).slice(0, 20);
}

function announce(store) {
  if (arriving) return;
  const state = store.getState();
  const { youtubeVideo, isPlaying, localHold, position } = state.player;
  const volume = Math.round(Math.min(1, Math.max(0, Number(state.settings?.masterVolume ?? 1))) * 100);
  const track = youtubeVideo?.id ? decodeTrackFields(youtubeVideo) : null;
  const clock = track && remoteClock()?.id === track.id ? remoteClock() : null;
  void publishPresence({ playing: Boolean(track && isPlaying && !localHold), track,
    position: clock ? clock.position : track ? position : 0, duration: clock?.duration || knownDuration(track?.duration), jam: inJam,
    volume, upcoming: track ? upcomingIds(state.player) : [] });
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
  return sendRemoteCommand(target, "transfer", { state }).then((ok) => { if (!ok && handoff === sent) handoff = null; return ok; });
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
      if (command.action === "seek") {
        const current = store.getState().player.youtubeVideo;
        if (current?.id) window.dispatchEvent(new CustomEvent(JAM_REMOTE_SEEK_EVENT, { detail: { videoId: current.id, queueEntryId: current.queueEntryId, currentTime: command.position } }));
        setTimeout(() => announce(store), 1000);
        return;
      }
      if (command.action === "volume") { store.dispatch(updateSetting({ key: "masterVolume", value: command.volume / 100 })); announce(store); return; }
      if (command.action === "queue") {
        if (latest.current.jam?.code) return; // a Jam's queue changes only through the Jam
        const tracks = await hydrateYouTubeTracks(command.ids).catch(() => []);
        const ordered = command.ids.map((id) => tracks.find((track) => track.id === id)).filter(Boolean);
        if (command.mode === "end") store.dispatch(fromRemote(appendToQueue(ordered)));
        else if (command.mode === "queue") ordered.forEach((track) => store.dispatch(fromRemote(addToQueue(track))));
        else [...ordered].reverse().forEach((track) => store.dispatch(fromRemote(playNextToQueue(track))));
        announce(store);
        return;
      }
      if (command.action !== "transfer" && command.action !== "pull") { control(command.action); return; }
      if (latest.current.jam?.code) return; // a Jam's queue belongs to the Jam
      if (command.action === "pull") { void handOver(store, command.deviceId); return; }
      setControlTarget(""); // music arriving here: this device plays it, it no longer steers another one
      const isCurrent = latest.current.begin();
      if (!isCurrent) return;
      const handover = receivedQueue(command.state, await hydrateYouTubeTracks(command.state.queue).catch(() => []));
      if (!handover || !isCurrent()) return;
      const { queue, index, startAt } = handover;
      arriving = command.state.playing ? { id: queue[index].id, startAt, until: Date.now() + START_MS } : null;
      setWaiting("");
      const radio = command.state.radio === true;
      store.dispatch(fromRemote(startYoutubePlayback({ queue, index, track: queue[index], queueMode: radio ? "radio" : "collection", autoExtend: !radio ? false : undefined, startAt, playing: command.state.playing })));
      announce(store);
    };
    void connectRemote((command) => void receive(command))
      .then((disconnect) => { if (closed) disconnect(); else { stop = disconnect; setControlSender(sendRemoteCommand); whenRemoteReady(() => announce(store)); } });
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
    return () => { closed = true; arriving = null; setControlSender(null); setControlTarget(""); clearInterval(timer); clearInterval(check); document.removeEventListener("visibilitychange", onVisible); stop(); };
  }, [enabled, scope.key, store]);

  // Tell the other devices straight away when the song or play state changes.
  const jamCode = jam?.code || "";
  const masterVolume = useSelector((state) => state.settings?.masterVolume);
  const upcomingKey = useSelector((state) => upcomingIds(state.player).join(","));
  useEffect(() => { inJam = Boolean(jamCode); if (jamCode) setControlTarget(""); if (enabled) announce(store); }, [enabled, playing, trackId, jamCode, store]);
  // A volume drag or a queue edit changes these many times a second: tell the others once it settles (the account's limit is 120 a minute).
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setTimeout(() => announce(store), 600);
    return () => clearTimeout(timer);
  }, [enabled, masterVolume, upcomingKey, store]);
  useEffect(() => { if (playing) { setWaiting(""); setPulling(""); } }, [playing]);

  // The sender pauses once the target says it plays the handed-over song.
  useEffect(() => {
    const device = handoff && devices.find((item) => item.deviceId === handoff.target);
    if (!device || device.seenAt < handoff.sentAt) return;
    if (Date.now() - handoff.sentAt > HANDOFF_MS) { toast.error(`${device.name} didn't take over`); handoff = null; return; }
    if (!device.playing || device.track?.id !== handoff.id) return;
    const steer = handoff.control;
    handoff = null;
    if (store.getState().player.isPlaying) control("pause");
    if (steer) setControlTarget(device.deviceId);
    toast(`Playing on ${device.name}`);
  }, [devices, store]);

  const controlling = useControlTarget();
  const steerClock = useNow(Boolean(controlling));
  // A closed tab stays on the list for up to 70 s; stop steering a device not heard from for 35 s (it announces every 25 s).
  const controlled = controlling ? devices.find((device) => device.deviceId === controlling && steerClock - device.seenAt < 35_000) : null;
  // The steered device went quiet (closed, offline): stop steering it.
  useEffect(() => {
    if (!controlling || controlled) return undefined;
    const timer = setTimeout(() => { if (controlTarget() === controlling) { setControlTarget(""); toast("Lost the connection to your other device"); } }, 5000);
    return () => clearTimeout(timer);
  }, [controlling, controlled]);

  const quiet = enabled && !playing && !fullScreen && !jam?.code && !pathname?.startsWith("/jam");
  const elsewhere = quiet && !controlled ? devices.find((device) => device.playing && device.track) : null;
  const now = useNow(Boolean(elsewhere));
  if (enabled && controlled && !fullScreen) return <ControllerDock device={controlled} store={store} />;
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
  const controlling = useControlTarget();
  const now = useNow(open);
  const command = (device, action) => void sendRemoteCommand(device.deviceId, action);
  const canMove = !jam?.code;
  const moveTo = (device) => {
    const sent = handOver(store, device.deviceId);
    if (!sent) return;
    onClose();
    void sent.then((ok) => {
      if (!ok) { toast.error(`Couldn't reach ${device.name}. Try again.`); return; }
      // Playing music: steer it once the other device really plays (the handoff check). Paused music: steer it now.
      if (handoff?.target === device.deviceId) handoff.control = true;
      else setControlTarget(device.deviceId);
      toast(`Moving to ${device.name}`);
    });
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
          {device.track && controlling !== device.deviceId && canMoveMusic(device) && <button type="button" onClick={() => { controlDevice(store, device); onClose(); }} className="btn-ghost min-h-11 rounded-full px-4 text-sm"
            aria-label={`Control ${device.name} from here`}>Control</button>}
        </div>}
      </li>)}</ul>
    </AccessibleDialog>;
}
