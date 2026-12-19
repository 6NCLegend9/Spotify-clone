// Offline library: which requests the service worker caches for browsing without a connection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LIBRARY_API_CACHE, LIBRARY_PAGE_CACHE, SONG_DETAILS_CACHE, THUMBNAIL_CACHE, LIBRARY_PAGES, OFFLINE_BANNER, THUMBNAIL_HOST, THUMBNAIL_MAX_ENTRIES, offlineStrategy,
} from "../src/utils/offlineLibrary.mjs";

const api = (path, method = "GET") => offlineStrategy({ url: `https://heykasa.app${path}`, method });
const page = (path) => offlineStrategy({ url: `https://heykasa.app${path}`, mode: "navigate", destination: "document" });

test("library data the pages read is cached network-first; nothing else under /api is", () => {
  for (const path of ["/api/favourite", "/api/userPlaylists", "/api/userPlaylists/songs?playlist=abc", "/api/history",
    "/api/followedArtists", "/api/auth/session"]) {
    assert.equal(api(path), "library-api", path);
  }
  assert.equal(api("/api/youtube-videos?id=dQw4w9WgXcQ&id=aaaaaaaaaaa"), "library-songs", "song details get their own cache");
  for (const path of ["/api/auth/csrf", "/api/auth/signout", "/api/auth/callback/credentials", "/api/auth/signin", "/api/signup", "/api/forgotPassword",
    "/api/youtube-search?q=x", "/api/youtube-playlist?id=top", "/api/youtube-album?id=x", "/api/youtube-radio", "/api/youtube-channel",
    "/api/catalog/search", "/api/catalog/lists", "/api/recommendations", "/api/notifications", "/api/settings",
    "/api/favourites", "/api/userPlaylists/like", "/api/followedArtists/releases", "/api/historyx"]) {
    assert.equal(api(path), null, path);
  }
});

test("only GET responses are cached: writes always go to the network", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(api("/api/favourite", method), null, method);
    assert.equal(api("/api/userPlaylists/songs", method), null, method);
  }
});

test("library page shells and the home start page are cached; auth and discovery pages are not", () => {
  for (const path of ["/", "/?utm_source=pwa", "/library", "/library/", "/library/liked", "/library/files",
    "/library/playlist/6565d8b3c2f2a1b2c3d4e5f6", "/recently-played", "/following"]) {
    assert.equal(page(path), "library-page", path);
  }
  for (const path of ["/login", "/signup", "/reset-password/abc", "/verify-email/abc", "/search", "/search/pop",
    "/youtube-playlist/top", "/album/x", "/artist/x", "/settings", "/library/playlist", "/library/playlist/a/b", "/libraryx"]) {
    assert.equal(page(path), null, path);
  }
  for (const path of LIBRARY_PAGES) assert.equal(page(path), "library-page", `warmed shell ${path}`);
  assert.ok(LIBRARY_PAGES.includes("/library/files"), "Your files (IndexedDB, plays offline) opens offline");
  // A same-origin non-navigation request to a page path (RSC prefetch) is not a page shell.
  assert.equal(offlineStrategy({ url: "https://heykasa.app/library?_rsc=abc", mode: "cors" }), null);
});

test("YouTube thumbnails the user has seen are cached first; other cross-origin requests are left alone", () => {
  const image = (url, destination = "image") => offlineStrategy({ url, sameOrigin: false, destination });
  assert.equal(image(`https://${THUMBNAIL_HOST}/vi/dQw4w9WgXcQ/mqdefault.jpg`), "thumbnail");
  assert.equal(image("https://yt3.ggpht.com/avatar.jpg"), null, "avatars are not library art");
  assert.equal(image("https://www.youtube.com/iframe_api", "script"), null);
  assert.equal(image(`https://${THUMBNAIL_HOST}/vi/dQw4w9WgXcQ/mqdefault.jpg`, "fetch"), null, "only <img> loads");
  assert.equal(offlineStrategy({ url: "https://www.googlevideo.com/videoplayback", sameOrigin: false, destination: "video" }), null, "never audio or video");
  assert.ok(THUMBNAIL_MAX_ENTRIES >= 200 && THUMBNAIL_MAX_ENTRIES <= 400);
});

test("the worker uses the shared rules, keeps its old rules and clears the library cache on sign-out", () => {
  const worker = readFileSync(new URL("../src/sw.js", import.meta.url), "utf8");
  assert.match(worker, /offlineStrategy/);
  assert.match(worker, /new NetworkOnly\(\)/, "non-library API routes stay network-only");
  assert.match(worker, /PRIVATE_ROUTE/);
  assert.match(worker, /statuses: \[200\]/, "a 401 or error body is never cached as library data");
  assert.match(worker, /LIBRARY_PAGES\.map/, "page shells are warmed on activate");
  const storage = readFileSync(new URL("../src/utils/accountStorage.mjs", import.meta.url), "utf8");
  for (const name of [LIBRARY_API_CACHE, SONG_DETAILS_CACHE, LIBRARY_PAGE_CACHE, THUMBNAIL_CACHE]) assert.ok(storage.includes(`"${name}"`), `sign-out clears ${name}, the cache the worker fills`);
  assert.match(OFFLINE_BANNER, /^You’re offline\./);
});

test("sign-out deletes every cache the worker fills", async () => {
  const deleted = [];
  const events = [];
  const store = { length: 0, key: () => null, removeItem() {} };
  globalThis.window = { localStorage: store, sessionStorage: store, caches: { delete: async (name) => { deleted.push(name); return true; } }, dispatchEvent: (event) => events.push(event.type) };
  try {
    const { clearLocalAccountCaches, ACCOUNT_DATA_CLEARED } = await import("../src/utils/accountStorage.mjs");
    clearLocalAccountCaches();
    assert.deepEqual(deleted.sort(), [LIBRARY_API_CACHE, LIBRARY_PAGE_CACHE, SONG_DETAILS_CACHE, THUMBNAIL_CACHE].sort());
    assert.deepEqual(events, [ACCOUNT_DATA_CLEARED]);
  } finally {
    delete globalThis.window;
  }
});

test("the service worker may fetch the thumbnails it caches (its fetches follow connect-src)", async () => {
  const { THUMBNAIL_HOST } = await import("../src/utils/offlineLibrary.mjs");
  const config = (await import("node:fs")).readFileSync(new URL("../next.config.js", import.meta.url), "utf8");
  const connect = config.match(/`connect-src ([^`]*)`/)?.[1] || "";
  assert.ok(connect.split(/\s+/).includes(`https://${THUMBNAIL_HOST}`), `connect-src must allow https://${THUMBNAIL_HOST}`);
});
