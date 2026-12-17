// "Your files": music the person adds from their own device. The files live only in
// this browser's IndexedDB; nothing here talks to HeyKasa's servers.
import { getActiveAccountOwner, subscribeActiveAccountOwner } from "./accountStorage.mjs";

// audio/* first: Android WebView builds its file picker from the first type.
export const LOCAL_AUDIO_ACCEPT = "audio/*,.mp3,.m4a,.aac,.flac,.ogg,.oga,.opus,.wav";
const AUDIO_EXTENSION = /\.(?:mp3|m4a|aac|flac|ogg|oga|opus|wav)$/i;
// shortcut: bigger files skip tag reading (each of the three taglib calls copies the whole file into wasm memory);
// one opened taglib handle would read it once, but its full API can't be checked here (not installed locally).
// Phones get a lower limit. Raise if people miss tags on long mixes.
export const tagReadLimit = (phone = Boolean(globalThis.matchMedia?.("(pointer: coarse)").matches)) => (phone ? 40 : 100) * 1024 * 1024;
const DB_NAME = "heykasa-your-files";
const STORE = "files";

// One database per account. Guests keep the old unnamed database, so files added before
// per-account databases stay where they were (no migration that could hand them to the wrong account).
export function localFilesDbName(owner) {
  return typeof owner === "string" && owner.startsWith("account:") ? `${DB_NAME}:${owner.slice("account:".length)}` : DB_NAME;
}

// After an account is deleted its files must not stay behind. The guest database is never deleted here.
export function deleteLocalFilesDb(owner) {
  const name = localFilesDbName(owner);
  if (name === DB_NAME || typeof indexedDB === "undefined") return Promise.resolve();
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    // Blocked (another tab holds it open) still deletes once that tab closes it; don't hold up sign-out for it.
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

// The owner is unknown while the session loads; wait for it so a signed-in person never sees the guest list.
export function knownOwner() {
  const owner = getActiveAccountOwner();
  if (owner !== undefined) return Promise.resolve(owner);
  return new Promise((resolve) => { const stop = subscribeActiveAccountOwner((next) => { if (next !== undefined) { stop(); resolve(next); } }); });
}

export function isAudioFile(file) {
  return Boolean(file) && (String(file.type || "").startsWith("audio/") || AUDIO_EXTENSION.test(String(file.name || "")));
}

// "Artist - Title.mp3" is the common naming; "01 - Title.mp3" is a track number, not an artist.
export function tagsFromFileName(name) {
  const base = String(name || "").replace(/\.[^.]+$/, "").replace(/_/g, " ").trim() || "Untitled";
  const [first, ...rest] = base.split(" - ");
  const title = rest.join(" - ").trim();
  if (!title) return { title: base, artist: "" };
  return /^\d+$/.test(first.trim()) ? { title, artist: "" } : { title, artist: first.trim() };
}

export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

export function isQuotaError(error) {
  return error?.name === "QuotaExceededError" || error?.code === 22;
}

// `owner` pins the database (a file being added stays with the account that added it); undefined means the current one.
async function openDatabase(owner) {
  const name = localFilesDbName(owner === undefined ? await knownOwner() : owner);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, work, owner) {
  const db = await openDatabase(owner);
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => { db.close(); resolve(request.result); };
    transaction.onabort = transaction.onerror = () => { db.close(); reject(transaction.error || request.error); };
  });
}

export async function listLocalFiles() {
  const files = await withStore("readonly", (store) => store.getAll());
  return files.sort((left, right) => left.addedAt - right.addedAt);
}
export const saveLocalFile = (record, owner) => withStore("readwrite", (store) => store.put(record), owner);
export const removeLocalFile = (id) => withStore("readwrite", (store) => store.delete(id));
export const clearLocalFiles = () => withStore("readwrite", (store) => store.clear());

function mediaDuration(file) {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    let timer;
    const done = () => {
      clearTimeout(timer);
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      audio.onloadedmetadata = audio.onerror = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    timer = setTimeout(done, 8000);
    audio.preload = "metadata";
    audio.onloadedmetadata = audio.onerror = done;
    audio.src = url;
  });
}

async function artworkDataUrl(blob, size = 160) {
  const image = await createImageBitmap(blob);
  const scale = Math.min(1, size / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close?.();
  return canvas.toDataURL("image/jpeg", 0.82);
}

// Title, artist, album, duration and a small cover from the file's tags; the file name when tags can't be read.
export async function readLocalFileDetails(file) {
  const details = { ...tagsFromFileName(file.name), album: "", duration: 0, artwork: "" };
  if (file.size <= tagReadLimit()) {
    try {
      const taglib = await import("taglib-wasm/simple");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = (value) => String((Array.isArray(value) ? value[0] : value) ?? "").trim();
      const tags = await taglib.readTags(bytes);
      if (text(tags?.title)) {
        details.title = text(tags.title);
        details.artist = text(tags.artist);
      }
      details.album = text(tags?.album);
      details.duration = Number((await taglib.readProperties(bytes).catch(() => null))?.length) || 0;
      const picture = (await taglib.readPictures(bytes).catch(() => []))?.[0];
      if (picture?.data?.length) {
        details.artwork = await artworkDataUrl(new Blob([picture.data], { type: picture.mimeType || "image/jpeg" })).catch(() => "");
      }
    } catch { /* Tags are optional: keep the file-name details. */ }
  }
  if (!details.duration) details.duration = await mediaDuration(file);
  return details;
}
