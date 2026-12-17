// Offline library: what the service worker keeps so the library can be browsed without a connection.
// Songs stream from YouTube's embedded player and its rules forbid caching audio, so offline is browse-only.

export const LIBRARY_API_CACHE = "library-api";
export const SONG_DETAILS_CACHE = "library-songs";
export const LIBRARY_PAGE_CACHE = "library-pages";
export const THUMBNAIL_CACHE = "thumbnails";
export const THUMBNAIL_MAX_ENTRIES = 300;
export const THUMBNAIL_HOST = "i.ytimg.com";
/** Message the worker posts to a page when the network failed and the cache answered instead. */
export const OFFLINE_MESSAGE = "heykasa:offline";
export const ONLINE_MESSAGE = "heykasa:online";

/** Page shells the worker warms on install, so the library opens offline even before a visit. */
export const LIBRARY_PAGES = ["/", "/library", "/library/liked", "/library/files", "/recently-played", "/following"];
const LIBRARY_PAGE = /^\/(?:library(?:\/(?:liked|files|playlist\/[^/]+))?|recently-played|following)\/?$/;
// Liked songs, playlists (list and songs), history and follows, plus the song details
// (/api/youtube-videos) the liked and playlist pages show. No other /api/youtube-* or /api/catalog/*
// route, and no auth route, is ever cached.
// /api/auth/session is the one auth route cached: without it next-auth reads "signed out" offline and the
// library pages hide behind their log-in notices. It is served from cache only when the network fails, and
// holds just the signed-in name, email and picture; sign-in, CSRF and sign-out are never cached.
const LIBRARY_API = /^\/api\/(?:favourite|userPlaylists(?:\/songs)?|history|followedArtists|youtube-videos|auth\/session)\/?$/;

/**
 * Which cache a request belongs to: "library-api" (network first), "library-songs" (song details, their own
 * cache so many lookups never evict the lists), "library-page" (network first),
 * "thumbnail" (cache first) or null (the worker's other rules decide).
 */
export function offlineStrategy({ url, method = "GET", mode = "", destination = "", sameOrigin = true } = {}) {
  const parsed = url instanceof URL ? url : new URL(String(url || ""), "http://localhost");
  if (method !== "GET") return null;
  if (!sameOrigin) return parsed.hostname === THUMBNAIL_HOST && destination === "image" ? "thumbnail" : null;
  if (mode === "navigate") return parsed.pathname === "/" || LIBRARY_PAGE.test(parsed.pathname) ? "library-page" : null;
  if (/^\/api\/youtube-videos\/?$/.test(parsed.pathname)) return "library-songs";
  return LIBRARY_API.test(parsed.pathname) ? "library-api" : null;
}

export const OFFLINE_BANNER = "You’re offline. Your library is here to browse; songs need a connection to play.";
export const OFFLINE_FILES_HINT = "Songs you added to Your files play offline";
export const OFFLINE_PLAY_TOOLTIP = "Songs need a connection to play";
