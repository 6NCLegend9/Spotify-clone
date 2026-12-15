import { accountStorageGeneration } from "@/utils/accountStorage.mjs";
import { requestJson } from "@/services/http";
import { knownDuration, withSavedDurations } from "@/utils/playlistDuration.mjs";
import { toUserError } from "@/utils/userError";
import { getPlaylistItems } from "@/utils/playlistItems.mjs";

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function validYouTubeIds(values = []) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value) => typeof value === "string" && YOUTUBE_ID_PATTERN.test(value)))];
}

const TRACK_CACHE_KEY = "HayKasa-track-cache-v1";
const TRACK_CACHE_TTL_MS = 30 * 60 * 1000;

function readTrackCache() {
  try {
    const raw = sessionStorage.getItem(TRACK_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeTrackCache(cache) {
  try {
    sessionStorage.setItem(TRACK_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Storage may be unavailable.
  }
}

function libraryLoadError(error, fallback) {
  const normalized = toUserError(error);
  return normalized.code === "UNAUTHORIZED"
    ? toUserError({ code: "UNAUTHORIZED", status: normalized.status })
    : toUserError(error, fallback);
}

// A saved song whose details didn't load (request failed or the server skipped it); never "removed".
const PENDING_TRACK = Object.freeze({
  title: "Song details unavailable", channel: "", thumbnail: "",
  unavailable: true, metadataPending: true,
  unavailableReason: "Retry loading song details",
});

export async function hydrateYouTubeTracks(values = [], { retainUnavailable = false, durations = {} } = {}) {
  const ids = validYouTubeIds(values);
  if (ids.length === 0) return [];
  const cacheGeneration = accountStorageGeneration();
  const cache = typeof window === "undefined" ? {} : readTrackCache();
  const now = Date.now();
  const missing = [];
  const hydrated = [];

  // Offline, an expired entry still beats a request that cannot be made.
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  ids.forEach((id) => {
    const cached = cache[id];
    if (cached?.track && (cached.expiresAt > now || offline) && knownDuration(cached.track.duration)) {
      hydrated.push(cached.track);
    } else {
      missing.push(id);
    }
  });

  if (missing.length === 0) {
    const byId = new Map(hydrated.map((track) => [track.id, track]));
    return withSavedDurations(ids.map((id) => byId.get(id)).filter(Boolean), durations);
  }

  const batches = [];
  for (let index = 0; index < missing.length; index += 50) {
    batches.push(missing.slice(index, index + 50));
  }

  const responses = await Promise.all(
    batches.map(async (batch) => {
      const params = new URLSearchParams();
      batch.forEach((id) => params.append("id", id));
      const data = await requestJson(`/api/youtube-videos?${params}`, {
        fallbackTitle: "Saved tracks unavailable",
        fallbackMessage: "We couldn’t load the tracks in this collection. Please try again.",
      });
      if (!data || !Array.isArray(data.tracks)) {
        throw toUserError(null, {
          fallbackCode: "INTERNAL_ERROR",
          title: "Saved tracks unavailable",
          message: "We couldn’t load the tracks in this collection. Please try again.",
        });
      }
      return data;
    }),
  );

  const fetched = responses.flatMap((data) => data.tracks);
  // Ids the server skipped this time (guest details limit): not gone, just not loaded yet.
  const pending = new Set(responses.flatMap((data) => (Array.isArray(data.pendingIds) ? data.pendingIds : [])));
  fetched.forEach((track) => {
    if (knownDuration(track.duration)) cache[track.id] = { track, expiresAt: now + TRACK_CACHE_TTL_MS };
    else delete cache[track.id];
  });
  if (typeof window !== "undefined" && cacheGeneration === accountStorageGeneration()) writeTrackCache(cache);

  const tracksById = new Map([
    ...hydrated.map((track) => [track.id, track]),
    ...fetched.map((track) => [track.id, track]),
  ]);
  // A successful details response omits deleted/private videos. Keep their saved
  // positions visible; request failures still throw instead of marking songs unavailable.
  if (!retainUnavailable) return withSavedDurations(ids.map((id) => tracksById.get(id)).filter(Boolean), durations);
  return withSavedDurations(ids.map((id) => tracksById.get(id) || (pending.has(id) ? { id, duration: 0, ...PENDING_TRACK } : {
    id, title: "Unavailable song", channel: "",
    thumbnail: "", duration: 0, unavailable: true, unavailableReason: "Video unavailable or private",
  })), durations);
}

export async function getFavouriteLibrary() {
  const fallback = {
    fallbackCode: "INTERNAL_ERROR",
    title: "Liked Songs unavailable",
    message: "We couldn’t load your Liked Songs. Please try again.",
  };
  try {
    const data = await requestJson("/api/favourite", {
      fallbackTitle: fallback.title,
      fallbackMessage: fallback.message,
    });
    if (!data?.data || typeof data.data !== "object") {
      throw toUserError(null, fallback);
    }
    return {
      ...data.data,
      favourites: Array.isArray(data.data.favourites) ? data.data.favourites : [],
      favouriteAddedAt:
        data.data.favouriteAddedAt && typeof data.data.favouriteAddedAt === "object"
          ? data.data.favouriteAddedAt
          : {},
    };
  } catch (error) {
    throw libraryLoadError(error, fallback);
  }
}

export async function getPublicLibrary() {
  const data = await requestJson("/api/recommendations", {
    fallbackTitle: "Featured playlists unavailable",
    fallbackMessage: "We couldn’t load featured playlists. Please try again.",
  });
  if (!data || typeof data !== "object") {
    throw toUserError(null, {
      fallbackCode: "INTERNAL_ERROR",
      title: "Featured playlists unavailable",
      message: "We couldn’t load featured playlists. Please try again.",
    });
  }
  return data;
}

export function valueFromDateMap(dateMap, id) {
  if (!dateMap) return null;
  if (dateMap instanceof Map) return dateMap.get(id) || null;
  return Object.hasOwn(dateMap, id) ? dateMap[id] || null : null;
}

// Fetch each recording once, then reconstruct the ordered saved occurrences.
// Metadata batching and Liked Songs keep their existing unique-id semantics.
export async function hydratePlaylistTracks(playlist) {
  const items = getPlaylistItems(playlist);
  const metadata = await hydrateYouTubeTracks(items.map(item => item.id), {
    retainUnavailable: true, durations: playlist.songDurations,
  });
  return playlistTracksWithMetadata(playlist, metadata);
}

// Canonical order is immediately usable after a mutation, without waiting for
// catalog metadata. A temporary metadata failure must not hide saved songs or
// claim that the source was deleted. Existing recordings are reused by content ID.
export function playlistTracksWithMetadata(playlist, metadata = []) {
  const byId = new Map(metadata.filter(track => !track.metadataPending).map(track => [track.id, track]));
  return withSavedDurations(getPlaylistItems(playlist).map(item => ({
    ...(byId.get(item.id) || PENDING_TRACK),
    id: item.id, playlistEntryId: item.entryId,
    addedAt: item.addedAt || valueFromDateMap(playlist.songAddedAt, item.id),
  })), playlist.songDurations);
}
