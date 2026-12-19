import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { listSlug } from "./catalog/catalogBuild.mjs";

// Lists, recommendations, Crowd radio and playlist auto-fill from the song catalog (CATALOG_SOURCE=database).
// The real routes and helpers run; the database is an in-memory fake, and YouTube and auth are stubs.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const esm = (value) => ({ __esModule: true, default: value });
const vid = (name) => name.padEnd(11, "0");
const thumb = (name) => `https://i.ytimg.com/vi/${vid(name)}/hqdefault.jpg`;

const song = (name, title, mbid, genres, popularity, extra = {}) => ({
  _id: vid(name), title, artists: [{ name: `Artist ${mbid}`, mbid }], genres, popularity, durationSec: 200, alternates: [], ...extra,
});
const songs = [
  song("a1", "Morning Light", "a", ["rock"], 100),
  song("a2", "River Song", "a", ["rock"], 90),
  song("a3", "Paper Planes", "a", ["rock"], 80),
  song("b1", "Night Drive", "b", ["rock"], 70),
  song("b2", "Glass House", "b", ["pop"], 60),
  song("c1", "Blue Smoke", "c", ["jazz"], 95),
  song("d1", "Iron Road", "d", ["rock"], 85),
  song("d2", "Wild Fire", "d", ["rock"], 50),
  song("x1", "Broken Thing", "d", ["rock"], 1000, { broken: true }),
];
const artists = [
  { _id: "a", name: "Artist a", similar: ["b"] },
  { _id: "b", name: "Artist b", similar: [] },
  { _id: "c", name: "Artist c", similar: [] },
  { _id: "d", name: "Artist d", similar: [] },
];
const catalogLists = [
  { _id: "top", title: "Top songs", kind: "top", songs: [vid("a1"), vid("c1"), vid("d1"), vid("a2")] },
  { _id: "genre:rock", title: "rock", kind: "genre", songs: [vid("a1"), vid("d1"), vid("b1")] },
  { _id: "genre:jazz", title: "jazz", kind: "genre", songs: [vid("c1")] },
  { _id: "decade:1990s", title: "1990s", kind: "decade", songs: [vid("a2")] },
  { _id: "new", title: "New releases", kind: "new", songs: [vid("d2")] },
];

// Just the Mongo filters the catalog code uses: equality, $in, $nin, $ne, $or, "artists.mbid".
function matches(doc, filter) {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$or") return condition.some((part) => matches(doc, part));
    const values = key === "artists.mbid" ? (doc.artists || []).map((artist) => artist.mbid) : [].concat(doc[key] ?? []);
    if (condition && typeof condition === "object" && !Array.isArray(condition)) {
      if ("$in" in condition) return values.some((value) => condition.$in.includes(value));
      if ("$nin" in condition) return !values.some((value) => condition.$nin.includes(value));
      if ("$ne" in condition) return !values.includes(condition.$ne);
    }
    return values.includes(condition);
  });
}
function fakeModel(docs) {
  const read = (rows) => (state.reads += 1, rows);
  const query = (rows) => ({
    sort: () => query([...rows].sort((a, b) => b.popularity - a.popularity)),
    limit: (count) => query(rows.slice(0, count)),
    lean: async () => structuredClone(rows),
  });
  return {
    find: (filter = {}) => query(read(docs).filter((doc) => matches(doc, filter))),
    findById: (id) => ({ lean: async () => structuredClone(read(docs).find((doc) => doc._id === id) ?? null) }),
    // Artist search: the text query must equal a name (Atlas Search itself is checked on the preview database).
    aggregate: async (pipeline) => read(docs).filter((doc) => doc.name.toLowerCase() === pipeline[0].$search.compound.should[0].text.query.toLowerCase()),
  };
}

const state = { account: null, created: [], reads: 0 };
const youtube = {
  calls: [],
  hasYouTubeApiKey: () => (youtube.calls.push("key"), false),
  youtubeFetch: async (endpoint) => (youtube.calls.push(endpoint), { ok: true, data: { items: [] } }),
  hydrateYoutubeCatalogTracks: async (tracks) => tracks,
  parseIsoDuration: () => 0,
  searchMusicGenreSongs: async () => (youtube.calls.push("genre"), []),
  searchMusicSimilarSongs: async () => (youtube.calls.push("similar"), []),
};
const stubs = {
  "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
  mongoose: esm({ isObjectIdOrHexString: () => true }),
  "@/utils/dbconnect": esm(async () => {}),
  "@/models/CatalogSong": esm(fakeModel(songs)),
  "@/models/CatalogArtist": esm(fakeModel(artists)),
  "@/models/CatalogList": esm(fakeModel(catalogLists)),
  "@/utils/youtubeApi": youtube,
  "@/utils/rateLimit": { getClientKey: () => "test", rateLimitUserId: async () => "", isRateLimited: async () => ({ limited: false }) },
  "@/utils/trustedOrigin": { isTrustedRequestOrigin: () => true },
  "@/utils/userAccount": { getAuthenticatedAccount: async () => state.account },
  "@/models/UserData": esm({ findById: () => ({ session: async () => ({ _id: "data", playlists: [] }) }), updateOne: async () => ({}) }),
  "@/models/User": esm({ db: { transaction: async (work) => work({}) } }),
  "@/models/Playlist": esm({ create: async ([doc]) => (state.created.push(doc), [{ ...doc, _id: "playlist", populate: async () => {} }]) }),
  "@/models/Genre": esm({}),
  "@/services/genreCatalog": {},
  "@/utils/coverValidation": { validatedCover: async () => "" },
  "@/models/JamRoom": esm({ findOne: () => ({ select() { return this; }, lean: async () => ({ _id: "room", members: ["alice"] }) }) }),
  "@/utils/jamSigning": { jamPublicKey: () => ({}) },
  // Profile signatures are covered by check-crowd-cache.mjs; here the verified profiles are given directly.
  "@/utils/crowdProfiles.mjs": { verifyCrowdProfiles: async (profiles) => profiles },
};

const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const loaded = { exports: {} };
  modules.set(file, loaded);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const resolve = (name) => {
    if (Object.hasOwn(stubs, name)) return stubs[name];
    if (name.startsWith("@/") || name.startsWith(".")) {
      let target = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(file), name);
      if (!path.extname(target)) target += existsSync(`${target}.js`) ? ".js" : ".mjs";
      return load(target);
    }
    return require(name);
  };
  new Function("require", "module", "exports", code)(resolve, loaded, loaded.exports);
  return loaded.exports;
}
const src = (file) => load(path.join(root, "src", file));
const lists = src("utils/catalogLists.mjs");
const get = (url) => {
  const request = new Request(`http://localhost:3000${url}`);
  request.nextUrl = new URL(request.url);
  return request;
};
const post = (url, body) => new Request(`http://localhost:3000${url}`, {
  method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify(body),
});
const realFetch = globalThis.fetch;
function catalogMode(on) {
  youtube.calls = [];
  state.created = [];
  state.reads = 0;
  if (on) process.env.CATALOG_SOURCE = "database";
  else delete process.env.CATALOG_SOURCE;
  // No youtube.com page or oEmbed request may happen in catalog mode either.
  globalThis.fetch = on ? async (url) => assert.fail(`network call in catalog mode: ${url}`) : realFetch;
}
test.after(() => catalogMode(false));

test("list IDs: catalog slugs (also encoded once more) are lists; YouTube playlist IDs and junk are not", () => {
  for (const id of ["top", "new", "genre:rock", "genre:hip-hop", "decade:1990s"]) assert.equal(lists.catalogListId(id), id);
  assert.equal(lists.catalogListId("genre%3Arock"), "genre:rock");
  for (const id of [
    "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf", "RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs", "OLAK5uy_kZ8mPa1Xl",
    "genre:", "genre:Rock", "decade:199s", "top ", "genre:rock/../x", "%E0%A4%A", "", null,
  ]) assert.equal(lists.catalogListId(id), "", String(id));
});

test("an old YouTube playlist link in catalog mode goes to search for its title; list IDs and junk stay on their page", async () => {
  const { youtubePlaylistFallback, YOUTUBE_PLAYLIST_GONE, listTitle } = await import("../src/utils/catalogListNames.mjs");
  assert.deepEqual(youtubePlaylistFallback("PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf", "Summer Hits"), { href: "/search/Summer%20Hits", message: YOUTUBE_PLAYLIST_GONE });
  assert.equal(youtubePlaylistFallback("RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs").href, "/search", "no title: the search page");
  assert.equal(youtubePlaylistFallback("OLAK5uy_kZ8mPa1Xl", "Playlist").href, "/search", "the page's default title is not a query");
  for (const id of ["top", "genre:rock", "genre%3Arock", "decade:1990s", "new", "", null, "junk", "PL", "<script>"]) assert.equal(youtubePlaylistFallback(id, "x"), null, String(id));
  assert.match(YOUTUBE_PLAYLIST_GONE, /Search for its songs/);
  // Browse tiles show the title the nightly build stores for the list.
  assert.deepEqual(["top songs", "new releases", "hip hop", "r&b", "k-pop", "1990s", "electronic"].map(listTitle), ["Top songs", "New releases", "Hip Hop", "R&B", "K-Pop", "1990s", "Electronic"]);
});

test("a catalog list maps to the /api/youtube-playlist response contract", () => {
  const tracks = [{ id: vid("a1"), title: "Morning Light" }];
  assert.deepEqual(lists.playlistResponse({ id: "genre:rock", title: "rock", kind: "genre", tracks }), {
    tracks,
    playlist: { id: "genre:rock", title: "rock", channel: "HeyKasa Music", thumbnail: thumb("a1") },
    nextPageToken: "",
    limit: 1,
  });
  assert.equal(lists.playlistResponse({ id: "new", title: "New releases", tracks: [] }).playlist.thumbnail, "");
});

test("recommendation seeds: newest liked songs, then recent listening; no history in a private session", () => {
  const profile = { favourites: [vid("f1"), vid("f2"), "bad"], songHistory: [{ id: vid("h1") }, vid("h2"), { id: vid("f2") }], settings: {} };
  assert.deepEqual(lists.recommendationSeedIds(profile, [vid("r1")]), [vid("f2"), vid("f1"), vid("r1"), vid("h1"), vid("h2")]);
  assert.deepEqual(lists.recommendationSeedIds({ ...profile, settings: { privateSession: true } }), [vid("f2"), vid("f1")]);
  assert.equal(lists.recommendationSeedIds({ favourites: Array.from({ length: 30 }, (_, i) => vid(`f${i}`)) }).length, 20);
  assert.deepEqual(lists.recommendationSeedIds(null), []);
});

test("saved genres map to MusicBrainz genres and to the genre lists the nightly build names", () => {
  assert.deepEqual(lists.genreNames(["Hip Hop & Rap", "R&B & Soul", "Pop", "pop", 7, null]), ["hip hop", "rap", "r&b", "soul", "pop"]);
  assert.deepEqual(lists.sharedGenres([{ genres: ["rock", "pop"] }, { genres: ["rock"] }], ["jazz", "pop"]), ["rock", "pop", "jazz"]);
  const cards = ["top", `genre:${listSlug("hip hop")}`, `genre:${listSlug("r&b")}`, "decade:1990s"].map((id) => lists.listCard(id, id, ""));
  const split = lists.splitLists(cards, ["hip hop", "r&b"]);
  assert.deepEqual(split.familiar.map((card) => card.id), ["genre:hip-hop", "genre:r-b"]);
  assert.deepEqual(split.exploration.map((card) => card.id), ["top", "decade:1990s"]);
  // Owning any video of a recording (an alternate too) counts as having the song.
  const owned = new Set([vid("a1"), vid("z9")]);
  assert.deepEqual(lists.unowned([{ _id: vid("a1") }, { _id: vid("a3"), alternates: [vid("z9")] }, { _id: vid("a2") }], owned).map((track) => track.id), [vid("a2")]);
});

test("songs like the seeds: same and similar artists, then shared genres by new artists, without owned or broken songs", async () => {
  const like = await lists.songsLike({ songIds: [vid("a1")], owned: [vid("a2")] });
  assert.deepEqual(like.familiar.map((track) => track.id), [vid("a3"), vid("b1"), vid("b2")]);
  assert.deepEqual(like.explore.map((track) => track.id), [vid("d1"), vid("d2")]);
  assert.deepEqual(like.genres, ["rock"]);
  assert.deepEqual((await lists.songsLike({ genres: ["jazz"] })).explore.map((track) => track.id), [vid("c1")]);
});

test("catalog mode: /api/youtube-playlist serves lists in the same contract and never calls YouTube", async () => {
  catalogMode(true);
  const { GET } = src("app/api/youtube-playlist/route.js");
  const response = await GET(get(`/api/youtube-playlist?id=${encodeURIComponent("genre:rock")}`));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["limit", "nextPageToken", "playlist", "tracks"]);
  assert.deepEqual(body.tracks.map((track) => track.id), [vid("a1"), vid("d1"), vid("b1")]);
  for (const key of ["id", "title", "channel", "channelId", "thumbnail", "duration"]) assert.ok(key in body.tracks[0], key);
  assert.deepEqual(body.playlist, { id: "genre:rock", title: "rock", channel: "HeyKasa Music", thumbnail: thumb("a1") });
  // DiscoveryPlaylist encodes its route param again; a still-encoded param must work too.
  const twice = await GET(get(`/api/youtube-playlist?id=${encodeURIComponent("genre%3Arock")}`));
  assert.equal((await twice.json()).playlist.id, "genre:rock");
  for (const id of ["PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf", "RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs", "OLAK5uy_kZ8mPa1Xl", "genre:missing"]) {
    const missing = await GET(get(`/api/youtube-playlist?id=${encodeURIComponent(id)}`));
    assert.equal(missing.status, 404, id);
    assert.equal((await missing.json()).title, "This playlist page is unavailable");
  }
  assert.equal((await GET(get("/api/youtube-playlist"))).status, 400);
  assert.deepEqual(youtube.calls, []);
});

test("catalog mode: playlist page metadata comes from the list, never from YouTube", async () => {
  catalogMode(true);
  const { generateMetadata } = src("app/youtube-playlist/[id]/layout.js");
  const meta = await generateMetadata({ params: Promise.resolve({ id: "genre%3Arock" }) });
  assert.equal(meta.title, "rock");
  assert.match(meta.alternates.canonical, /\/youtube-playlist\/genre%3Arock$/);
  assert.equal(meta.openGraph.images[0].url, thumb("a1"));
  assert.deepEqual(meta.robots, { index: true, follow: true });
  const old = await generateMetadata({ params: { id: "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf" } });
  assert.equal(old.title, "Playlist");
  assert.deepEqual(old.robots, { index: false, follow: false });
  assert.deepEqual(youtube.calls, []);
});

test("catalog mode: recommendations keep their sections, seed from the user's songs and leave out what they have", async () => {
  catalogMode(true);
  const { GET } = src("app/api/recommendations/route.js");
  state.account = { userData: { favourites: [vid("a1")], songHistory: [{ id: vid("b1") }], genres: ["Jazz"], settings: {} } };
  const body = await (await GET(get("/api/recommendations"))).json();
  assert.equal(body.mode, "personalized");
  assert.equal(body.source, "catalog");
  assert.deepEqual(Object.keys(body.sections).sort(), ["charts", "explore", "featuredPlaylists", "forYou", "genres", "newReleases", "trending"]);
  const forYou = body.sections.forYou.tracks.map((track) => track.id);
  const explore = body.sections.explore.tracks.map((track) => track.id);
  assert.deepEqual(new Set(forYou), new Set([vid("a2"), vid("a3"), vid("b2")]));
  // Shared genres (rock from the seeds, then the saved Jazz) by artists that are neither seed nor similar.
  assert.deepEqual(new Set(explore), new Set([vid("d1"), vid("d2"), vid("c1")]));
  for (const owned of [vid("a1"), vid("b1"), vid("x1")]) assert.ok(![...forYou, ...explore].includes(owned), owned);
  assert.ok(body.sections.forYou.tracks.every((track) => track.reason && track.thumbnail === `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`));
  const playlists = [...body.sections.forYou.playlists, ...body.sections.explore.playlists];
  assert.deepEqual(body.sections.forYou.playlists.map((list) => list.id).sort(), ["genre:jazz", "genre:rock"]);
  assert.ok(playlists.every((list) => list.channel === "HeyKasa Music" && list.thumbnail.startsWith("https://i.ytimg.com/vi/")));
  assert.deepEqual(body.sections.featuredPlaylists, playlists);
  assert.deepEqual(youtube.calls, []);
});

test("catalog mode: guests get the top list and the nightly lists", async () => {
  catalogMode(true);
  const { GET } = src("app/api/recommendations/route.js");
  state.account = null;
  const body = await (await GET(get("/api/recommendations"))).json();
  assert.equal(body.mode, "guest");
  assert.equal(body.basis, "popular");
  const tracks = [...body.sections.forYou.tracks, ...body.sections.explore.tracks].map((track) => track.id);
  assert.deepEqual(new Set(tracks), new Set([vid("a1"), vid("c1"), vid("d1"), vid("a2")]));
  assert.equal(body.sections.featuredPlaylists.length, catalogLists.length);
  assert.deepEqual(youtube.calls, []);
});

test("catalog mode: Crowd radio seeds from the room's artists and genres with listener attribution", async () => {
  catalogMode(true);
  const { POST } = src("app/api/crowd-radio/route.js");
  state.account = { user: { _id: "alice" }, email: "alice@example.invalid" };
  const profiles = [{ id: "alice", name: "Alice", artists: ["Artist a"], genres: ["Jazz"] }];
  const response = await POST(post("/api/crowd-radio", { code: "ABCDEF", profiles }));
  assert.equal(response.status, 200);
  const body = await response.json();
  const byId = new Map(body.tracks.map((track) => [track.id, track]));
  assert.deepEqual([...byId.keys()].sort(), [vid("a1"), vid("a2"), vid("b1"), vid("b2"), vid("c1")].sort());
  assert.equal(byId.get(vid("a1")).reason, "Because Alice listens to Artist a");
  assert.deepEqual(byId.get(vid("c1")).owners, ["alice"]);
  assert.equal(byId.get(vid("c1")).genre, "Jazz");
  assert.deepEqual(body.seeds.map((seed) => seed.term), ["Artist a", "Jazz"]);
  assert.deepEqual(youtube.calls, []);
});

test("catalog mode: an auto-filled playlist gets songs of its theme's genres", async () => {
  catalogMode(true);
  const { POST } = src("app/api/userPlaylists/route.js");
  state.account = { user: { _id: "alice" }, userData: { _id: "data", playlists: [], genres: [] } };
  const response = await POST(post("/api/userPlaylists", { name: "Loud", category: "Rock", autoFill: true }));
  assert.equal(response.status, 200);
  // Rock songs, at most two per artist (a3 is A's third); pop and broken songs are left out.
  assert.deepEqual(new Set(state.created[0].songs), new Set([vid("a1"), vid("a2"), vid("b1"), vid("d1"), vid("d2")]));
  assert.deepEqual(youtube.calls, []);
});

test("flag off: YouTube playlist IDs and playlist auto-fill take the YouTube path and never read the catalog", async () => {
  catalogMode(false);
  const playlist = await src("app/api/youtube-playlist/route.js").GET(get("/api/youtube-playlist?id=PLabcdefghijklmnop"));
  assert.equal(playlist.status, 503);
  state.account = { user: { _id: "alice" }, userData: { _id: "data", playlists: [], genres: [] } };
  await src("app/api/userPlaylists/route.js").POST(post("/api/userPlaylists", { name: "Loud", category: "Rock", autoFill: true }));
  assert.deepEqual(state.created[0].songs, []);
  assert.deepEqual(youtube.calls, ["key", "search", "search", "search"]);
  assert.equal(state.reads, 0);
});

test("flag off: Top charts, New releases, genre and decade lists still open from the catalog", async () => {
  catalogMode(false);
  const playlist = await src("app/api/youtube-playlist/route.js").GET(get("/api/youtube-playlist?id=genre%3Arock"));
  assert.equal(playlist.status, 200);
  assert.ok(state.reads > 0);
});
