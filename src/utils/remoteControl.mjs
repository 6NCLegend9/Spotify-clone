// Spotify-style control: while this device controls another one, songs started or queued here
// go to that device and it keeps the sound; this device only shows and steers it.
import { playbackTransfer } from "./remote.mjs";

let target = "";
let sender = null;
const listeners = new Set();

export const controlTarget = () => target;
export function setControlTarget(deviceId) {
  const next = typeof deviceId === "string" ? deviceId : "";
  if (next === target) return;
  target = next;
  listeners.forEach((listener) => listener());
}
export function subscribeControlTarget(listener) { listeners.add(listener); return () => listeners.delete(listener); }
// The Remote connection registers how to send a command; null while it is offline (actions then play here).
export function setControlSender(send) { sender = typeof send === "function" ? send : null; }

const ids = (tracks) => (Array.isArray(tracks) ? tracks : [tracks]).map((track) => track?.id).filter(Boolean);

/** The command a player action becomes while controlling another device, or null for actions that stay here. */
export function routeAction(action) {
  // What a device does on another device's orders, and its own automatic queue top-ups (radio, Jam), stay here.
  if (action?.meta?.remote) return null;
  const payload = action?.payload;
  switch (action?.type) {
    case "player/startYoutubePlayback": {
      const queue = Array.isArray(payload?.queue) && payload.queue.length ? payload.queue : [payload?.track];
      const state = playbackTransfer({ queue, current: payload?.track, position: payload?.startAt || 0, playing: payload?.playing !== false });
      if (!state) return null;
      // A single search or home song starts radio here; the other device should keep going the same way.
      const radio = payload.queueMode === "radio" || (payload.queueMode !== "collection" && payload.autoExtend !== false);
      return { action: "transfer", extra: { state: radio ? { ...state, radio: true } : state } };
    }
    case "player/playNextToQueue":
    case "player/addToQueue": {
      const list = ids(payload).slice(0, 1);
      return list.length ? { action: "queue", extra: { ids: list, mode: action.type === "player/addToQueue" ? "queue" : "next" } } : null;
    }
    // A Play press (search results press Play right after starting a song): the other device plays, this one stays silent.
    case "player/playPause":
      return payload === true && action.meta?.intent !== false ? { action: "play", extra: {} } : null;
    default:
      return null;
  }
}

export const remoteControlMiddleware = () => (next) => (action) => {
  const route = target && sender ? routeAction(action) : null;
  if (!route) return next(action);
  sender(target, route.action, route.extra);
  return undefined;
};
