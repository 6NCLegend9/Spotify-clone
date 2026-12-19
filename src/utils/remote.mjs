// Remote: your signed-in devices see each other, send play/pause/skip, and hand playback over.
// Every message is checked here on the server and signed, like Jam events.
import { allowlistedMediaUrl } from "./mediaUrl.mjs";

export const REMOTE_ACTIONS = ["play", "pause", "next", "previous", "transfer", "pull", "seek", "volume", "queue"];
export const REMOTE_MAX_UPCOMING = 20;
export const REMOTE_MAX_ADD = 50;
export const REMOTE_STALE_MS = 70_000;
export const REMOTE_MAX_QUEUE = 100;
const MAX_SECONDS = 86_400;
const DEVICE = /^[A-Za-z0-9-]{8,40}$/;
const VIDEO = /^[A-Za-z0-9_-]{11}$/;
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const seconds = (value) => (Number.isFinite(value) ? Math.round(Math.min(MAX_SECONDS, Math.max(0, value))) : 0);

export function remotePresence(value) {
  if (!value || typeof value !== "object" || !DEVICE.test(value.deviceId || "")) return null;
  const track = value.track && typeof value.track === "object" ? {
    id: VIDEO.test(value.track.id || "") ? value.track.id : "",
    title: text(value.track.title, 200),
    channel: text(value.track.channel, 120),
    thumbnail: allowlistedMediaUrl(value.track.thumbnail),
  } : null;
  const volume = Number.isInteger(value.volume) && value.volume >= 0 && value.volume <= 100 ? value.volume : null;
  const upcoming = Array.isArray(value.upcoming) ? value.upcoming.filter((id) => typeof id === "string" && VIDEO.test(id)).slice(0, REMOTE_MAX_UPCOMING) : [];
  return { deviceId: value.deviceId, name: text(value.name, 40) || "Device", playing: value.playing === true, track: track?.title ? track : null,
    position: seconds(value.position), duration: seconds(value.duration), ...(value.jam === true ? { jam: true } : {}),
    ...(volume === null ? {} : { volume }), ...(upcoming.length ? { upcoming } : {}) };
}

// A device in a Jam ignores transfer and pull (the Jam owns its queue), so music can't move to or from it.
export const canMoveMusic = (device) => device?.jam !== true;

// A transfer carries only video IDs (the receiver loads the songs itself), where to start and whether to play.
function transferState(state) {
  if (!state || typeof state !== "object" || !Array.isArray(state.queue) || state.queue.length < 1 || state.queue.length > REMOTE_MAX_QUEUE
    || !state.queue.every((id) => typeof id === "string" && VIDEO.test(id))
    || !Number.isInteger(state.index) || state.index < 0 || state.index >= state.queue.length
    || typeof state.position !== "number" || !(state.position >= 0 && state.position <= MAX_SECONDS) || typeof state.playing !== "boolean") return null;
  if (state.radio !== undefined && typeof state.radio !== "boolean") return null;
  return { queue: [...state.queue], index: state.index, position: state.position, playing: state.playing, ...(state.radio === true ? { radio: true } : {}) };
}

export function remoteCommand(value) {
  if (!value || typeof value !== "object" || !DEVICE.test(value.deviceId || "") || !DEVICE.test(value.target || "")
    || value.deviceId === value.target || !REMOTE_ACTIONS.includes(value.action)) return null;
  const command = { deviceId: value.deviceId, target: value.target, action: value.action };
  if (value.action === "seek") {
    return typeof value.position === "number" && value.position >= 0 && value.position <= MAX_SECONDS ? { ...command, position: value.position } : null;
  }
  if (value.action === "volume") {
    return Number.isInteger(value.volume) && value.volume >= 0 && value.volume <= 100 ? { ...command, volume: value.volume } : null;
  }
  if (value.action === "queue") {
    const ids = Array.isArray(value.ids) ? value.ids : [];
    if (ids.length < 1 || ids.length > REMOTE_MAX_ADD || !ids.every((id) => typeof id === "string" && VIDEO.test(id))) return null;
    if (!["next", "queue", "end"].includes(value.mode)) return null;
    return { ...command, ids: [...ids], mode: value.mode };
  }
  if (value.action !== "transfer") return command;
  const state = transferState(value.state);
  return state ? { ...command, state } : null;
}

// What this device hands over: up to 100 songs around the current one, its position and play state.
export function playbackTransfer({ queue, current, position, playing }) {
  if (!VIDEO.test(current?.id || "")) return null;
  const list = (Array.isArray(queue) ? queue : []).filter((track) => VIDEO.test(track?.id || ""));
  const at = list.findIndex((track) => (current.queueEntryId ? track.queueEntryId === current.queueEntryId : track.id === current.id));
  const ids = at < 0 ? [current.id] : list.map((track) => track.id);
  const index = Math.max(at, 0);
  const start = Math.max(0, Math.min(index, ids.length - REMOTE_MAX_QUEUE));
  return { queue: ids.slice(start, start + REMOTE_MAX_QUEUE), index: index - start,
    position: Math.min(MAX_SECONDS, Math.max(0, Number(position) || 0)), playing: playing === true };
}

// The receiver's queue from the songs it could load. If the current song no longer loads, the next one starts from 0.
export function receivedQueue(state, tracks) {
  const byId = new Map((Array.isArray(tracks) ? tracks : []).filter((track) => track?.id).map((track) => [track.id, track]));
  const queue = [];
  let index = -1;
  let startAt = 0;
  state.queue.forEach((id, at) => {
    const track = byId.get(id);
    if (!track) return;
    if (index < 0 && at >= state.index) { index = queue.length; startAt = at === state.index ? state.position : 0; }
    queue.push(track);
  });
  return index < 0 ? null : { queue, index, startAt };
}

// Where another device's song is now, guessed from its last message.
export function remotePosition(device, now = Date.now()) {
  const position = (device?.position || 0) + (device?.playing ? Math.max(0, now - (device.seenAt || now)) / 1000 : 0);
  return device?.duration > 0 ? Math.min(device.duration, position) : position;
}

// Devices seen recently, newest first, without this device.
export function liveDevices(devices, selfId, now = Date.now()) {
  return [...devices.values()].filter((device) => device.deviceId !== selfId && now - device.seenAt < REMOTE_STALE_MS)
    .sort((first, second) => second.seenAt - first.seenAt);
}

// A duplicated tab copies sessionStorage, so before using its device id a tab asks the others whether one already uses it.
export function askDeviceIdTaken(channel, id, timeoutMs = 150) {
  return new Promise((resolve) => {
    const onMessage = ({ data }) => { if (data?.type === "taken" && data.id === id) done(true); };
    const done = (taken) => { clearTimeout(timer); channel.removeEventListener("message", onMessage); resolve(taken); };
    const timer = setTimeout(() => done(false), timeoutMs);
    channel.addEventListener("message", onMessage);
    channel.postMessage({ type: "who", id });
  });
}

export function answerDeviceIdQuestions(channel, currentId) {
  channel.addEventListener("message", ({ data }) => { if (data?.type === "who" && data.id === currentId()) channel.postMessage({ type: "taken", id: data.id }); });
}

export function deviceName(userAgent = "") {
  if (/\bHayKasaAndroid\//.test(userAgent)) return "Android app";
  if (/\bElectron\//.test(userAgent)) return "Windows app";
  const system = /iPhone|iPad/.test(userAgent) ? "iPhone or iPad" : /Android/.test(userAgent) ? "Android" : /Windows/.test(userAgent) ? "Windows"
    : /Mac OS X/.test(userAgent) ? "Mac" : /Linux/.test(userAgent) ? "Linux" : "";
  return system ? `Browser on ${system}` : "Browser";
}
