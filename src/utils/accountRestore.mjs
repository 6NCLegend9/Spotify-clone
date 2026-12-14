import { ARTIST_ID_PATTERN } from "./artistNavigation.mjs";
import { displayName } from "./inputText.mjs";
import { allowlistedMediaUrl } from "./mediaUrl.mjs";
import { normalizePlaylistCategory } from "./playlistThemes.js";
import { MAX_SAVED_TRANSITIONS, parseTransition } from "./transitionStore.mjs";
import { DEFAULT_MIX, parsePlaylistMix } from "./transitions.mjs";
import { validatedSettings } from "./userSettingsValidation.mjs";

// Turns a HeyKasa export file into data that is safe to merge into the
// signed-in account. Everything is re-validated with the limits the app uses
// elsewhere; ids, owners, emails and unknown fields in the file are ignored, so
// a tampered export can only add ordinary library items to the importer's own
// account.

export const RESTORE_LIMITS = Object.freeze({
  favourites: 500,
  history: 100,
  searches: 30,
  followedArtists: 100,
  notInterested: 500,
  labels: 50,
  languages: 12,
  playlists: 200,
  playlistSongs: 500,
  likedPlaylists: 500,
});

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const COVER_DATA_URL = /^data:image\/(?:jpeg|png|webp);base64,/;

const list = (value) => (Array.isArray(value) ? value : []);
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const date = (value) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.getTime() <= Date.now() ? parsed : null;
};
const uniqueBy = (items, key, max) => {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const k = key(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
};
const videoIds = (value, max) => uniqueBy(list(value).filter((id) => typeof id === "string" && VIDEO_ID.test(id)), (id) => id, max);
const labels = (value) => uniqueBy(list(value).map((v) => text(v, 60)).filter(Boolean), (v) => v.toLowerCase(), RESTORE_LIMITS.labels);
const LANGUAGE = /^[\p{L}][\p{L}\p{M}\s-]{1,39}$/u;
// Consent-style choices are not carried over: the person turns them on again
// on the new account, where the app asks for them properly.
const NOT_RESTORED_SETTINGS = new Set(["discordPresence", "discordPresenceConsent", "browserNotifications", "listeningInsights", "privateSession", "shareListening"]);

function restoredSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const fail = (message) => { throw new RestoreFileError(message); };
  let settings;
  try {
    settings = validatedSettings(value, fail);
  } catch {
    // One bad value should not cost the rest: keep each setting that passes alone.
    settings = {};
    for (const [key, setting] of Object.entries(value)) {
      try { Object.assign(settings, validatedSettings({ [key]: setting }, fail)); } catch { /* skipped */ }
    }
  }
  for (const key of NOT_RESTORED_SETTINGS) delete settings[key];
  return settings;
}

export class RestoreFileError extends Error {}

export function planAccountRestore(file) {
  if (!file || typeof file !== "object" || Array.isArray(file) || ![1, 2].includes(file.formatVersion)) {
    throw new RestoreFileError("This isn't a HeyKasa export file.");
  }
  const profile = file.profile && typeof file.profile === "object" && !Array.isArray(file.profile) ? file.profile : {};

  const favourites = videoIds(profile.favourites, RESTORE_LIMITS.favourites);
  const addedAt = profile.favouriteAddedAt && typeof profile.favouriteAddedAt === "object" ? profile.favouriteAddedAt : {};
  const favouriteAddedAt = Object.fromEntries(favourites.flatMap((id) => {
    const when = date(addedAt[id]);
    return when ? [[id, when]] : [];
  }));

  const history = uniqueBy(list(profile.songHistory).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !VIDEO_ID.test(entry.id)) return [];
    return [{
      id: entry.id,
      source: "youtube",
      playedAt: (date(entry.playedAt) || new Date(0)).toISOString(),
      title: text(entry.title, 200),
      channel: text(entry.channel, 120),
      thumbnail: allowlistedMediaUrl(entry.thumbnail),
    }];
  }), (entry) => entry.id, RESTORE_LIMITS.history);

  const followedArtistsMeta = uniqueBy(list(profile.followedArtistsMeta).flatMap((artist) => {
    const name = text(artist?.name, 100);
    const channelId = text(artist?.channelId, 40);
    if (!name || (channelId && !ARTIST_ID_PATTERN.test(channelId))) return [];
    return [{ name, channelId, thumbnail: allowlistedMediaUrl(artist?.thumbnail), followedAt: date(artist?.followedAt) || new Date() }];
  }), (artist) => artist.channelId || artist.name.toLowerCase(), RESTORE_LIMITS.followedArtists);
  const followedArtists = uniqueBy(
    [...followedArtistsMeta.map((artist) => artist.channelId || artist.name), ...list(profile.followedArtists).map((v) => text(v, 100))].filter(Boolean),
    (v) => v.toLowerCase(), RESTORE_LIMITS.followedArtists,
  );

  const playlists = list(file.playlists).slice(0, RESTORE_LIMITS.playlists).flatMap((playlist) => {
    const name = displayName(playlist?.name, 80, { truncate: true });
    if (!name) return [];
    // Playlists may list a song more than once on purpose, so keep repeats.
    const songs = list(playlist.songs).filter((id) => typeof id === "string" && VIDEO_ID.test(id)).slice(0, RESTORE_LIMITS.playlistSongs);
    const songAddedAtRaw = playlist.songAddedAt && typeof playlist.songAddedAt === "object" ? playlist.songAddedAt : {};
    return [{
      name,
      description: text(playlist.description, 300),
      songs,
      songAddedAt: Object.fromEntries([...new Set(songs)].flatMap((id) => {
        const when = date(songAddedAtRaw[id]);
        return when ? [[id, when]] : [];
      })),
      visibility: playlist.visibility === "public" ? "public" : "private",
      category: normalizePlaylistCategory(playlist.category),
      subgenre: text(playlist.subgenre, 48),
      pinned: playlist.pinned === true,
      folder: displayName(playlist.folder, 40, { truncate: true }) || "",
      smartShuffle: playlist.smartShuffle === true,
      mix: parsePlaylistMix(playlist.mix) || { ...DEFAULT_MIX },
      coverImage: typeof playlist.coverImage === "string" && COVER_DATA_URL.test(playlist.coverImage) ? playlist.coverImage : "",
    }];
  });

  return {
    favourites,
    favouriteAddedAt,
    history,
    searches: uniqueBy(list(profile.searches).map((v) => text(v, 100)).filter(Boolean), (v) => v.toLowerCase(), RESTORE_LIMITS.searches),
    followedArtists,
    followedArtistsMeta,
    notInterested: videoIds(profile.notInterested, RESTORE_LIMITS.notInterested),
    genres: labels(profile.genres),
    tags: labels(profile.tags),
    language: uniqueBy(list(profile.language).map((v) => text(v, 40).replace(/\s+/g, " ")).filter((v) => LANGUAGE.test(v)), (v) => v.toLocaleLowerCase("en"), RESTORE_LIMITS.languages),
    explicitContent: typeof profile.explicitContent === "boolean" ? profile.explicitContent : undefined,
    settings: restoredSettings(profile.settings),
    // Saved song transitions from the export; bad or extra entries are dropped.
    transitions: list(profile.transitions).map((item) => item && parseTransition(item)).filter(Boolean).slice(0, MAX_SAVED_TRANSITIONS),
    likedPlaylistIds: uniqueBy(list(profile.likedPlaylists).map(String).filter((id) => OBJECT_ID.test(id)), (id) => id.toLowerCase(), RESTORE_LIMITS.likedPlaylists),
    playlists,
  };
}

// Existing account data comes first; restored items fill in what is missing.
export function mergeUnique(current, incoming, max, key = (v) => v) {
  return uniqueBy([...list(current), ...list(incoming)], key, max);
}
