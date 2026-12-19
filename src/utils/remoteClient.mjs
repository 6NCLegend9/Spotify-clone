// Browser side of Remote: one realtime connection per tab while the player is open.
import { jamEnvelopeVerifier } from "./jamSignedChannel.mjs";
import { REMOTE_STALE_MS, answerDeviceIdQuestions, askDeviceIdTaken, deviceName, liveDevices } from "./remote.mjs";
import { getSupabase, isSupabaseConfigured } from "./supabaseClient";

const devices = new Map();
const listeners = new Set();
let connection = null;
let selfId = "";
const DEVICE_KEY = "heykasa:remote:device";
const newDeviceId = () => { selfId = crypto.randomUUID(); try { sessionStorage.setItem(DEVICE_KEY, selfId); } catch {} };

export function selfDeviceId() {
  if (selfId) return selfId;
  try { selfId = sessionStorage.getItem(DEVICE_KEY) || ""; } catch {}
  if (!/^[A-Za-z0-9-]{8,40}$/.test(selfId)) newDeviceId();
  return selfId;
}

// Kept across reloads of this tab; a duplicated tab (same sessionStorage) gets a new id once another tab answers for it.
let claim = null;
let claimChannel = null;
function claimDeviceId() {
  if (claim) return claim;
  if (typeof BroadcastChannel !== "function") return (claim = Promise.resolve());
  const channel = claimChannel = new BroadcastChannel("heykasa-remote");
  answerDeviceIdQuestions(channel, selfDeviceId);
  return (claim = askDeviceIdTaken(channel, selfDeviceId()).then((taken) => { if (taken) newDeviceId(); }));
}
// A page frozen in the back/forward cache could not answer: a tab duplicated meanwhile may now hold this id, so ask again.
if (typeof window !== "undefined") window.addEventListener?.("pageshow", (event) => {
  if (!event.persisted || !claim) return;
  claimChannel?.close?.(); // the old channel would answer this page's own question
  claim = null;
  void claimDeviceId();
});

let snapshot = [];
// React needs the same array until something changes, so the list is rebuilt only here.
const notify = () => { snapshot = liveDevices(devices, selfDeviceId()); listeners.forEach((listener) => listener()); };
export function subscribeRemoteDevices(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function remoteDevices() { return snapshot; }
export const remoteAvailable = () => isSupabaseConfigured();

async function signed(event, payload) {
  const response = await fetch("/api/remote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event, payload }) });
  if (!response.ok) throw new Error("Remote message was refused");
  return (await response.json()).data;
}

async function send(event, payload) {
  const current = connection;
  if (!current?.ready) return false;
  const envelope = await signed(event, payload);
  return current === connection && (await current.raw.send({ type: "broadcast", event, payload: envelope })) === "ok";
}

// Connects this tab; `onCommand(command)` runs with the verified command when another device controls this one.
export async function connectRemote(onCommand) {
  if (!isSupabaseConfigured()) return () => {};
  const attempt = {};
  connection = attempt;
  await claimDeviceId();
  const grant = await fetch("/api/remote").then((response) => (response.ok ? response.json() : null)).catch(() => null);
  const supabase = grant?.channel ? await getSupabase() : null;
  if (connection !== attempt || !supabase) return () => {};
  const verify = await jamEnvelopeVerifier(grant.publicKey, grant.channel);
  const raw = supabase.channel(grant.channel, { config: { broadcast: { self: false } } });
  Object.assign(attempt, { raw, ready: false });
  raw.on("broadcast", { event: "presence" }, async ({ payload }) => {
    const data = await verify(payload, "presence");
    if (connection !== attempt || !data?.payload?.deviceId) return;
    devices.set(data.payload.deviceId, { ...data.payload, seenAt: Date.now() });
    notify();
  }).on("broadcast", { event: "command" }, async ({ payload }) => {
    const data = await verify(payload, "command");
    if (connection === attempt && data?.payload?.target === selfDeviceId()) onCommand(data.payload);
  }).subscribe((state) => { attempt.ready = state === "SUBSCRIBED"; if (attempt.ready) attempt.onReady?.(); });
  // Drop devices that went quiet, and forget them.
  const sweep = setInterval(() => {
    const now = Date.now();
    devices.forEach((device, id) => { if (now - device.seenAt >= REMOTE_STALE_MS) devices.delete(id); });
    if (snapshot.length !== liveDevices(devices, selfDeviceId()).length) notify();
  }, 15_000);
  return () => {
    clearInterval(sweep);
    if (connection === attempt) { connection = null; devices.clear(); notify(); }
    void supabase.removeChannel(raw);
  };
}

export function whenRemoteReady(callback) { if (connection) connection.onReady = callback; }

export function publishPresence({ playing, track, position = 0, duration = 0, jam = false, volume = null, upcoming = [] }) {
  return send("presence", { deviceId: selfDeviceId(), name: deviceName(navigator.userAgent), playing: Boolean(playing), position, duration, ...(jam ? { jam: true } : {}),
    ...(Number.isInteger(volume) ? { volume } : {}), ...(upcoming.length ? { upcoming } : {}),
    track: track ? { id: track.id, title: track.title, channel: track.channel || track.artist || "", thumbnail: track.thumbnail || "" } : null }).catch(() => false);
}

// `extra` carries the action's fields: { state } for "transfer", { position } for "seek", { volume } (0-100) for "volume",
// { ids, mode: "next" | "end" } for "queue".
export function sendRemoteCommand(target, action, extra = {}) {
  return send("command", { ...extra, deviceId: selfDeviceId(), target, action }).catch(() => false);
}

// The player dock's live clock, so a handover starts where this device is now.
let clock = null;
export function setRemoteClock(value) { clock = value; }
export function remoteClock() { return clock; }
