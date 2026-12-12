"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import AccessibleDialog from "@/components/AccessibleDialog";
import FeatureIcon from "@/components/FeatureIcon";
import useAccountScope from "@/hooks/useAccountScope";
import {
  connectRemote, publishPresence, remoteAvailable, remoteDevices, sendRemoteCommand, subscribeRemoteDevices, whenRemoteReady,
} from "@/utils/remoteClient.mjs";
import { cleanArtist, cleanTitle } from "@/utils/text";

const useDevices = () => useSyncExternalStore(subscribeRemoteDevices, remoteDevices, () => []);

// Mounted with the player dock: shares what this device plays and obeys the others.
export function RemoteWatcher({ playing, track, onPlayPause, onNext, onPrevious }) {
  const scope = useAccountScope();
  const latest = useRef({});
  latest.current = { playing, track, onPlayPause, onNext, onPrevious };
  const signedIn = scope.status === "authenticated";
  useEffect(() => {
    if (!signedIn || !remoteAvailable()) return undefined;
    let stop = () => {};
    let closed = false;
    const announce = () => publishPresence(latest.current);
    void connectRemote((action) => {
      const current = latest.current;
      if ((action === "play" && !current.playing) || (action === "pause" && current.playing)) current.onPlayPause?.();
      if (action === "next") current.onNext?.();
      if (action === "previous") current.onPrevious?.();
    }).then((disconnect) => { if (closed) disconnect(); else { stop = disconnect; whenRemoteReady(announce); } });
    const timer = setInterval(announce, 25_000);
    return () => { closed = true; clearInterval(timer); stop(); };
  }, [signedIn, scope.key]);
  // Tell the other devices straight away when the song or play state changes.
  useEffect(() => { if (signedIn) void publishPresence(latest.current); }, [signedIn, playing, track?.id]);
  return null;
}

export default function RemoteButton({ className = "" }) {
  const scope = useAccountScope();
  const [open, setOpen] = useState(false);
  const devices = useDevices();
  if (scope.status !== "authenticated" || !remoteAvailable()) return null;
  const command = (device, action) => void sendRemoteCommand(device.deviceId, action);
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={devices.length ? `Remote: ${devices.length} other ${devices.length === 1 ? "device" : "devices"}` : "Remote"}
      className={`icon-btn h-11 w-11 ${devices.length ? "text-[#3CC8D8]" : ""} ${className}`}><FeatureIcon name="remote" size={19} /></button>
    <AccessibleDialog open={open} onClose={() => setOpen(false)} titleId="remote-title" panelClassName="w-full max-w-md rounded-xl bg-[var(--navy-panel)] p-5 text-white shadow-2xl sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="remote-title" className="text-2xl font-bold">Your devices</h2>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="icon-btn h-11 w-11"><X size="1em" /></button>
      </div>
      {!devices.length && <p role="status" className="text-sm leading-6 text-[var(--muted)]">Open HeyKasa on another phone, computer or browser with the same account and play something. It will show up here so you can control it.</p>}
      <ul className="space-y-3">{devices.map((device) => <li key={device.deviceId} className="rounded-lg bg-[var(--navy-raised)] p-3">
        <p className="text-sm font-semibold">{device.name}</p>
        <p className="mt-1 truncate text-xs text-[var(--muted)]">{device.track ? `${device.playing ? "Playing" : "Paused"}: ${cleanTitle(device.track.title)} · ${cleanArtist(device.track.channel)}` : "Nothing playing"}</p>
        {device.track && <div className="mt-2 flex gap-1" role="group" aria-label={`Control ${device.name}`}>
          <button type="button" onClick={() => command(device, "previous")} aria-label={`Previous song on ${device.name}`} className="icon-btn h-11 w-11"><SkipBack size="1.1em" /></button>
          <button type="button" onClick={() => command(device, device.playing ? "pause" : "play")} aria-label={`${device.playing ? "Pause" : "Play"} on ${device.name}`} className="icon-btn h-11 w-11">{device.playing ? <Pause size="1.1em" fill="currentColor" /> : <Play size="1.1em" fill="currentColor" />}</button>
          <button type="button" onClick={() => command(device, "next")} aria-label={`Next song on ${device.name}`} className="icon-btn h-11 w-11"><SkipForward size="1.1em" /></button>
        </div>}
      </li>)}</ul>
    </AccessibleDialog>
  </>;
}
