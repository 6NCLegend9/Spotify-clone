// Remote: your signed-in devices see each other and can send play/pause/skip.
// Every message is checked here on the server and signed, like Jam events.
import { allowlistedMediaUrl } from "./mediaUrl.mjs";

export const REMOTE_ACTIONS = ["play", "pause", "next", "previous"];
export const REMOTE_STALE_MS = 70_000;
const DEVICE = /^[A-Za-z0-9-]{8,40}$/;
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export function remotePresence(value) {
  if (!value || typeof value !== "object" || !DEVICE.test(value.deviceId || "")) return null;
  const track = value.track && typeof value.track === "object" ? {
    title: text(value.track.title, 200),
    channel: text(value.track.channel, 120),
    thumbnail: allowlistedMediaUrl(value.track.thumbnail),
  } : null;
  return { deviceId: value.deviceId, name: text(value.name, 40) || "Device", playing: value.playing === true, track: track?.title ? track : null };
}

export function remoteCommand(value) {
  if (!value || typeof value !== "object" || !DEVICE.test(value.deviceId || "") || !DEVICE.test(value.target || "")
    || value.deviceId === value.target || !REMOTE_ACTIONS.includes(value.action)) return null;
  return { deviceId: value.deviceId, target: value.target, action: value.action };
}

// Devices seen recently, newest first, without this device.
export function liveDevices(devices, selfId, now = Date.now()) {
  return [...devices.values()].filter((device) => device.deviceId !== selfId && now - device.seenAt < REMOTE_STALE_MS)
    .sort((first, second) => second.seenAt - first.seenAt);
}

export function deviceName(userAgent = "") {
  if (/\bHayKasaAndroid\//.test(userAgent)) return "Android app";
  if (/\bElectron\//.test(userAgent)) return "Windows app";
  const system = /iPhone|iPad/.test(userAgent) ? "iPhone or iPad" : /Android/.test(userAgent) ? "Android" : /Windows/.test(userAgent) ? "Windows"
    : /Mac OS X/.test(userAgent) ? "Mac" : /Linux/.test(userAgent) ? "Linux" : "";
  return system ? `Browser on ${system}` : "Browser";
}
