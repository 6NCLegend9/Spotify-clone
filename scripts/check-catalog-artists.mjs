// Artist pages, releases and followed artists in song-catalog mode (CATALOG_SOURCE=database).
// The real routes and catalog modules run against an in-memory stand-in for the two catalog
// collections; YouTube helpers throw, so any YouTube call in catalog mode fails the test.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as navigation from "../src/utils/artistNavigation.mjs";
import * as shape from "../src/utils/catalogShape.mjs";
import { planAccountRestore } from "../src/utils/accountRestore.mjs";

const nativeRequire = createRequire(import.meta.url);
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const R1 = "aaaaaaaa-0000-4000-8000-000000000001";
const R2 = "aaaaaaaa-0000-4000-8000-000000000002";
const UC_A = "UC" + "a".repeat(22);
const thumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
const song = (_id, artists, popularity, album, extra = {}) => ({
  _id, title: `Song ${_id}`, artists: artists.map(([name, mbid]) => ({ name, mbid })), popularity, durationSec: 200,
  ...(album ? { album } : {}), source: "musicbrainz", ...extra,
});
const db = {
  catalogArtists: [
    { _id: A, name: "Artist A", aliases: ["A Alias"], genres: ["pop"], popularity: 100, similar: [], youtubeChannelId: UC_A },
    { _id: B, name: "Artist B", aliases: [], genres: ["pop"], popularity: 90, similar: [] },
    { _id: C, name: "Artist C", aliases: [], genres: ["rock"], popularity: 80, similar: [A] },
  ],
  catalogSongs: [
    song("aaaaaaaaaa1", [["Artist A", A]], 50, { title: "First", mbid: R1, year: 2025 }, { createdAt: new Date("2026-06-01T00:00:00Z") }),
    song("aaaaaaaaaa2", [["Artist A", A], ["Artist B", B]], 40, { title: "First", mbid: R1, year: 2025 }),
    song("aaaaaaaaaa3", [["Artist A", A]], 60, { title: "Second", mbid: R2, year: 2019 }),
    song("aaaaaaaaaa4", [["Artist A", A]], 10),
    song("aaaaaaaaaa5", [["Artist A", A]], 99, { title: "First", mbid: R1, year: 2025 }, { broken: true }),
    song("bbbbbbbbbb1", [["Artist B", B]], 70, { title: "Third", mbid: "bbbbbbbb-0000-4000-8000-000000000003", year: 2026 }, { createdAt: new Date("2026-12-10T08:00:00Z") }),
    song("bbbbbbbbbb2", [["Artist B", B]], 20),
    song("bbbbbbbbbb3", [["Artist B", B]], 5),
  ],
};

// --- An in-memory stand-in for the Mongo queries the catalog code makes ---
const valuesAt = (doc, key) => key.split(".")
  .reduce((values, part) => values.flatMap((value) => (Array.isArray(value) ? value.map((item) => item?.[part]) : [value?.[part]])), [doc])
  .flat().filter((value) => value !== undefined);
const matches = (doc, filter) => Object.entries(filter).every(([key, condition]) => {
  const values = valuesAt(doc, key);
  if (condition === null || typeof condition !== "object") return values.includes(condition);
  return Object.entries(condition).every(([op, arg]) => {
    if (op === "$in") return values.some((value) => arg.includes(value));
    if (op === "$ne") return !values.includes(arg);
    if (op === "$gte") return values.some((value) => value >= arg);
    if (op === "$exists") return (values.length > 0) === arg;
    throw new Error(`unsupported ${op}`);
  });
});
const project = (doc, fields) => (fields
  ? Object.fromEntries(Object.entries(doc).filter(([key]) => key === "_id" || Object.keys(fields).some((field) => field.split(".")[0] === key)))
  : doc);
const sortBy = (rows, spec) => {
  const [[key, direction]] = Object.entries(spec);
  return [...rows].sort((left, right) => direction * ((valuesAt(left, key)[0] ?? 0) - (valuesAt(right, key)[0] ?? 0)));
};
function aggregate(rows, pipeline) {
  for (const stage of pipeline) {
    const [[name, arg]] = Object.entries(stage);
    if (name === "$search") {
      const text = arg.compound.should[0].text.query.toLowerCase();
      rows = sortBy(rows.filter((doc) => [doc.name, ...doc.aliases].some((value) => value.toLowerCase() === text)), { popularity: -1 });
    } else if (name === "$match") rows = rows.filter((doc) => matches(doc, arg));
    else if (name === "$sort") rows = sortBy(rows, arg);
    else if (name === "$limit") rows = rows.slice(0, arg);
    else if (name === "$project") rows = rows.map((doc) => project(doc, arg));
    else if (name === "$lookup") {
      rows = rows.map((doc) => ({
        ...doc,
        [arg.as]: aggregate(db[arg.from].filter((other) => valuesAt(other, arg.foreignField).includes(doc[arg.localField])), arg.pipeline),
      }));
    } else throw new Error(`unsupported ${name}`);
  }
  return rows;
}
const calls = [];
function model(collection) {
  const query = (filter, fields, many) => {
    calls.push(collection);
    let rows = db[collection].filter((doc) => matches(doc, filter));
    const chain = {
      sort: (spec) => { rows = sortBy(rows, spec); return chain; },
      limit: (count) => { rows = rows.slice(0, count); return chain; },
      lean: async () => (many ? rows.map((doc) => project(doc, fields)) : rows[0] ? project(rows[0], fields) : null),
    };
    return chain;
  };
  return {
    find: (filter, fields) => query(filter, fields, true),
    findOne: (filter, fields) => query(filter, fields, false),
    aggregate: async (pipeline) => { calls.push(collection); return aggregate(db[collection], pipeline); },
  };
}

// --- Load real source files as CommonJS with their "@/..." imports supplied here ---
const youtubeCalls = [];
const youtubeAnswers = {};
const youtube = new Proxy({}, {
  get: (_, name) => (name === "__esModule" ? undefined : (...args) => { youtubeCalls.push(String(name)); return youtubeAnswers[name]?.(...args); }),
});
const status = { VALIDATION_ERROR: 400, NOT_FOUND: 404, FORBIDDEN: 403, RATE_LIMITED: 429, SERVICE_UNAVAILABLE: 503 };
const shared = {
  "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
  "@/utils/apiResponse": {
    apiError: (code, options = {}) => Response.json({ error: code, ...options }, { status: status[code] || 500 }),
    handleApiError: (error) => Response.json({ error: String(error?.stack || error) }, { status: 500 }),
    readRequestJson: (request) => request.json(),
  },
  "@/utils/rateLimit": { getClientKey: () => "qa", rateLimitUserId: async () => "", isRateLimited: async () => ({ limited: false }) },
  "@/utils/youtubeApi": youtube,
  "@/utils/dbconnect": { __esModule: true, default: async () => {} },
  "@/models/CatalogSong": { __esModule: true, default: model("catalogSongs") },
  "@/models/CatalogArtist": { __esModule: true, default: model("catalogArtists") },
  "@/models/CatalogList": { __esModule: true, default: model("catalogLists") },
  "@/utils/artistNavigation.mjs": navigation,
  "@/utils/catalogShape.mjs": shape,
};
function load(file, deps = {}) {
  const source = new URL(file, import.meta.url);
  const output = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(source, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const resolve = (name) => {
    if (name in deps) return deps[name];
    if (name in shared) return shared[name];
    // Other app modules load as they are; they must not need a database or the network here.
    const pathname = fileURLToPath(name.startsWith("@/") ? new URL(`../src/${name.slice(2)}`, import.meta.url) : new URL(name, source));
    return nativeRequire(/\.m?js$/.test(pathname) ? pathname : [".js", ".mjs"].map((ext) => pathname + ext).find(existsSync));
  };
  new Function("require", "module", "exports", compiled)(resolve, output, output.exports);
  return output.exports;
}
shared["@/utils/catalog.mjs"] = load("../src/utils/catalog.mjs");
const catalogArtists = load("../src/utils/catalogArtists.mjs");
shared["@/utils/catalogArtists.mjs"] = catalogArtists;
const get = async (file, url) => {
  const response = await load(file).GET({ nextUrl: new URL(url, "http://localhost") });
  return { status: response.status, body: await response.json() };
};
const catalogMode = (on = true) => { process.env.CATALOG_SOURCE = on ? "database" : "youtube"; };
afterEach(() => { delete process.env.CATALOG_SOURCE; youtubeCalls.length = 0; calls.length = 0; });

// --- Pure logic ---
test("artist IDs: YouTube channel IDs and MusicBrainz IDs both open artist pages", () => {
  const { ARTIST_ID_PATTERN, artistPageHref, musicReleaseHref, artistChannelChoices } = navigation;
  for (const id of [UC_A, "UC" + "b".repeat(20), A]) assert.equal(ARTIST_ID_PATTERN.test(id), true, id);
  for (const id of ["", "UC123", "ABCDEF00-0000-4000-8000-000000000000", `${A}x`, "11111111111141118111111111111111", "evil"]) assert.equal(ARTIST_ID_PATTERN.test(id), false, id);
  assert.equal(artistPageHref(A, "Artist A"), `/artist/${A}?name=Artist%20A`);
  assert.equal(artistPageHref(UC_A, "Artist A"), `/artist/${UC_A}?name=Artist%20A`);
  assert.equal(artistPageHref("evil", "Artist A"), "/artist?name=Artist%20A");
  assert.equal(musicReleaseHref(R1), `/album/${R1}`);
  assert.equal(musicReleaseHref("MPREb_abcdef"), "/album/MPREb_abcdef");
  assert.equal(musicReleaseHref("ABCDEF00-0000-4000-8000-000000000000"), "");
  assert.deepEqual(artistChannelChoices([{ id: A, title: "Artist A" }, { id: "x", title: "Bad" }], "").map((item) => item.id), [A]);
});

test("credits from catalog songs keep their MusicBrainz IDs", () => {
  const track = shape.catalogTrack(db.catalogSongs[1]);
  assert.deepEqual(navigation.trackArtistCredits(track), [{ name: "Artist A", channelId: A }, { name: "Artist B", channelId: B }]);
  assert.deepEqual(navigation.normalizeArtistCredits([{ name: "Artist A", id: A }, { name: "artist a", channelId: UC_A }, { name: "Bad", channelId: "evil" }]),
    [{ name: "Artist A", channelId: A }, { name: "Bad" }]);
  assert.equal(navigation.trackIsByArtist(track, B, "Someone else"), true);
  assert.equal(navigation.trackIsByArtist(track, C, "Artist A"), false);
});

test("an exported follow keeps a MusicBrainz artist ID", () => {
  const plan = planAccountRestore({ formatVersion: 2, profile: { followedArtistsMeta: [{ name: "Artist A", channelId: A }, { name: "Bad", channelId: "evil" }] } });
  assert.deepEqual(plan.followedArtistsMeta.map((artist) => artist.channelId), [A]);
});

test("albums group by release MBID, most popular first, pictured by their top song; the type is guessed from the songs", () => {
  const songs = [db.catalogSongs[2], db.catalogSongs[0], db.catalogSongs[1], db.catalogSongs[3], { _id: "x", album: { title: "No id" } }];
  assert.deepEqual(catalogArtists.groupAlbums(songs), [
    { id: R2, title: "Second", type: "", year: "2019", thumbnail: thumb("aaaaaaaaaa3") },
    { id: R1, title: "First", type: "", year: "2025", thumbnail: thumb("aaaaaaaaaa1") },
  ]);
  // A reissue (same title and year, another release MBID) is not listed twice; a different year is.
  const reissue = { ...db.catalogSongs[0], _id: "aaaaaaaaaa9", album: { ...db.catalogSongs[0].album, mbid: "11111111-2222-4333-8444-555555555555" } };
  const remaster = { ...reissue, _id: "aaaaaaaaaa8", album: { ...reissue.album, mbid: "11111111-2222-4333-8444-666666666666", title: "First ", year: 2026 } };
  assert.deepEqual(catalogArtists.groupAlbums([db.catalogSongs[0], reissue, remaster]).map((a) => [a.id, a.year]), [[R1, "2025"], ["11111111-2222-4333-8444-666666666666", "2026"]]);
  const { album, tracks } = catalogArtists.albumFromSongs(R1, [db.catalogSongs[0], db.catalogSongs[1]]);
  assert.deepEqual(album, { id: R1, title: "First", description: "", artists: [{ name: "Artist A", channelId: A }], thumbnail: thumb("aaaaaaaaaa1"), year: "2025", type: "ep" });
  assert.deepEqual(tracks.map((track) => track.id), ["aaaaaaaaaa1", "aaaaaaaaaa2"]);
  assert.equal(catalogArtists.albumFromSongs(R1, []), null);
  // No stored type: 1 song is a single, 2-6 songs under 30 minutes an EP, anything else an album; the page shows "Release" for "".
  const { releaseType } = catalogArtists;
  const long = (count, durationSec) => Array.from({ length: count }, (_, index) => ({ _id: `s${index}`, durationSec }));
  assert.equal(releaseType([]), "");
  assert.equal(releaseType(long(1, 3000)), "single");
  assert.equal(releaseType(long(6, 299)), "ep");
  assert.equal(releaseType(long(6, 300)), "album", "six songs at 30 minutes");
  assert.equal(releaseType(long(7, 60)), "album", "seven short songs");
  assert.equal(releaseType(long(2, undefined)), "ep", "unknown durations count as 0");
  assert.equal(catalogArtists.albumFromSongs(R2, [db.catalogSongs[2]]).album.type, "single");
});

test("release rows: songs by followed artists that entered HeyKasa in the last 14 days, most popular first, credited to the stored follow ID", () => {
  const now = Date.UTC(2026, 11, 12);
  const rows = catalogArtists.followedReleaseRows([...db.catalogSongs, db.catalogSongs[0]], new Map([[A, UC_A], [B, B]]), 2025, now);
  // June's song and the undated ones are not new; the broken one has no date either.
  assert.deepEqual(rows.map((row) => [row.id, row.channelId]), [["bbbbbbbbbb1", B]]);
  assert.deepEqual(Object.keys(rows[0]), ["id", "title", "channel", "channelId", "publishedAt", "thumbnail", "artistThumbnail", "seedQuery", "genre"]);
  // createdAt, not the album year ("2026" would read as 1 January).
  assert.equal(rows[0].publishedAt, "2026-12-10T08:00:00.000Z");
  assert.deepEqual(catalogArtists.followedReleaseRows(db.catalogSongs, new Map([[A, UC_A], [B, B]]), 2025, Date.UTC(2026, 11, 25)), [], "15 days later it is old news");
});

test("release rows: a catalog fill is not a burst of new releases (album year, 14-day window, 2 per artist, 10 per day)", () => {
  const now = Date.UTC(2026, 11, 12);
  const day = (offset, hour = 9) => new Date(Date.UTC(2026, 11, 12 - offset, hour));
  const mbid = (index) => `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const filled = (artist, index, year, createdAt, popularity) => song(`fill${artist}${index}`.padEnd(11, "x").slice(0, 11), [[`Artist ${artist}`, mbid(artist)]], popularity, { title: `Album ${artist}`, mbid: R1, year }, { createdAt });
  const songs = [
    // Artist 1: four songs from this year entered in the fill two days ago; only the two most popular are new.
    filled(1, 1, 2026, day(2), 10), filled(1, 2, 2026, day(2), 40), filled(1, 3, 2026, day(2), 30), filled(1, 4, 2026, day(2), 20),
    // Old albums that entered in the fill are not new releases, however popular.
    filled(2, 1, 2010, day(2), 999), filled(2, 2, 1999, day(1), 999),
    // Last year's album counts; one entered 15 days ago does not; one dated in the future does not.
    filled(3, 1, 2025, day(2), 50), filled(3, 2, 2025, day(15), 60), filled(3, 3, 2026, day(-1), 70),
    // Artists 4-9 push the fill day past 10 new releases; artist 10's song entered yesterday still gets through.
    ...[4, 5, 6, 7, 8, 9].flatMap((artist) => [filled(artist, 1, 2026, day(2), 5), filled(artist, 2, 2026, day(2), 4)]),
    filled(10, 1, 2026, day(1), 1),
  ];
  const follows = new Map(Array.from({ length: 10 }, (_, index) => [mbid(index + 1), `follow-${index + 1}`]));
  const rows = catalogArtists.followedReleaseRows(songs, follows, 2025, now);
  const byArtist = new Map();
  for (const row of rows) byArtist.set(row.channelId, [...(byArtist.get(row.channelId) || []), row.id]);
  assert.deepEqual(byArtist.get("follow-1"), ["fill12xxxxx", "fill13xxxxx"], "two most popular per artist");
  assert.equal(byArtist.has("follow-2"), false, "old albums never become new releases");
  assert.deepEqual(byArtist.get("follow-3"), ["fill31xxxxx"], "window: 15 days ago and the future are out");
  assert.equal(rows.filter((row) => row.publishedAt.startsWith("2026-12-10")).length, 10, "ten per day of entry");
  assert.deepEqual(byArtist.get("follow-10"), ["fill101xxxx"], "another day is not capped by the fill day");
  assert.equal(rows.length, 11);
  assert.equal(catalogArtists.NEW_RELEASE_WINDOW_MS, 14 * 24 * 60 * 60 * 1000);
});

test("stored follows keep only the artist ID and name", () => {
  const followedAt = new Date("2026-01-02");
  assert.deepEqual(catalogArtists.catalogFollows([{ name: "Artist A", channelId: UC_A, thumbnail: "https://yt3.ggpht.com/x", followedAt }, { name: "Legacy" }], new Map([[UC_A, A]])),
    [{ name: "Artist A", channelId: A, thumbnail: "", followedAt }, { name: "Legacy", channelId: "", thumbnail: "", followedAt: null }]);
});

// --- Routes in catalog mode: same response shapes, no YouTube ---
test("artist sections: header with genres, top songs, albums and same-genre artists", async () => {
  catalogMode();
  const { status: code, body } = await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${A}`);
  assert.equal(code, 200, JSON.stringify(body));
  assert.deepEqual(body.artist, { id: A, title: "Artist A", description: "", thumbnail: thumb("aaaaaaaaaa3"), banner: "", genres: ["pop"] });
  assert.deepEqual(body.popularTracks.map((track) => track.id), ["aaaaaaaaaa3", "aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa4"]);
  assert.deepEqual(body.releases.map((release) => [release.id, release.type, release.year]), [[R2, "", "2019"], [R1, "", "2025"]]);
  assert.deepEqual(body.relatedArtists, [{ id: B, title: "Artist B", thumbnail: thumb("bbbbbbbbbb1") }]);
  assert.deepEqual([body.playlists, body.musicVideos], [[], []]);
  // C lists A as similar, so similar wins over genre.
  assert.deepEqual((await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${C}`)).body.relatedArtists.map((artist) => artist.id), [A]);
  assert.equal((await get("../src/app/api/artist-sections/route.js", "/api/artist-sections?id=evil")).status, 400);
  assert.equal((await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${R1}`)).status, 404);
  assert.deepEqual((await get("../src/app/api/artist-sections/route.js", "/api/artist-sections?name=a%20alias")).body, { artist: { thumbnail: thumb("aaaaaaaaaa3") } });
  assert.deepEqual((await get("../src/app/api/artist-sections/route.js", "/api/artist-sections?name=Nobody")).body, { artist: { thumbnail: "" } });
  assert.deepEqual(youtubeCalls, []);
});

test("old UC links answer with only the artist's header, so the page moves to the MBID page and loads once", async () => {
  catalogMode();
  const artist = { id: A, title: "Artist A", description: "", thumbnail: thumb("aaaaaaaaaa3"), banner: "", genres: ["pop"] };
  assert.deepEqual((await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${UC_A}`)).body,
    { artist, popularTracks: [], releases: [], playlists: [], musicVideos: [], relatedArtists: [] });
  assert.deepEqual((await get("../src/app/api/youtube-channel/route.js", `/api/youtube-channel?id=${UC_A}&name=Old`)).body, { artist, tracks: [], nextPageToken: "" });
  // Per route: the artist and their picture. No song lists, albums or related artists.
  assert.deepEqual(calls, ["catalogArtists", "catalogArtists", "catalogArtists", "catalogArtists"]);
  // A UC link the catalog can't map is a 404 (the page shows "We don't have this artist yet", not Try again).
  for (const route of ["artist-sections", "youtube-channel"]) {
    assert.equal((await get(`../src/app/api/${route}/route.js`, `/api/${route}?id=UC${"z".repeat(22)}`)).status, 404, route);
  }
  assert.deepEqual(youtubeCalls, []);
});

test("artist songs, also played and releases come from the catalog", async () => {
  catalogMode();
  const channel = await get("../src/app/api/youtube-channel/route.js", `/api/youtube-channel?id=${A}`);
  assert.equal(channel.status, 200);
  assert.deepEqual(channel.body.artist, { id: A, title: "Artist A", description: "", thumbnail: thumb("aaaaaaaaaa3"), banner: "", genres: ["pop"] });
  assert.equal(channel.body.nextPageToken, "");
  assert.deepEqual(channel.body.tracks.map((track) => track.channelId), [A, A, A, A]);
  assert.equal((await get("../src/app/api/youtube-channel/route.js", `/api/youtube-channel?id=${B.replace("2", "9")}`)).status, 404);

  const also = await get("../src/app/api/channel-rabbit-hole/route.js", `/api/channel-rabbit-hole?id=${A}&video=aaaaaaaaaa3`);
  assert.deepEqual(also.body.tracks.map((track) => track.id), ["bbbbbbbbbb1", "bbbbbbbbbb2"]);

  const album = await get("../src/app/api/youtube-album/route.js", `/api/youtube-album?id=${R1}`);
  assert.equal(album.body.album.title, "First");
  assert.deepEqual([album.body.album.type, album.body.album.year], ["ep", "2025"]);
  assert.deepEqual(album.body.tracks.map((track) => track.id), ["aaaaaaaaaa1", "aaaaaaaaaa2"]);
  assert.equal((await get("../src/app/api/youtube-album/route.js", "/api/youtube-album?id=MPREb_abcdef")).status, 400);
  assert.equal((await get("../src/app/api/youtube-album/route.js", `/api/youtube-album?id=${A}`)).status, 404);
  assert.deepEqual(youtubeCalls, []);
});

test("with the flag off the routes still read YouTube and refuse MusicBrainz IDs", async () => {
  catalogMode(false);
  youtubeAnswers.fetchYouTubeArtistSections = async (id) => ({ artist: { id }, popularTracks: [], releases: [], playlists: [], musicVideos: [], relatedArtists: [] });
  youtubeAnswers.hasYouTubeApiKey = () => true;
  assert.equal((await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${UC_A}`)).body.artist.id, UC_A);
  assert.equal((await get("../src/app/api/artist-sections/route.js", `/api/artist-sections?id=${A}`)).status, 400);
  assert.equal((await get("../src/app/api/youtube-channel/route.js", `/api/youtube-channel?id=${A}`)).status, 400);
  assert.equal((await get("../src/app/api/channel-rabbit-hole/route.js", `/api/channel-rabbit-hole?id=${A}`)).status, 400);
  assert.equal((await get("../src/app/api/youtube-album/route.js", `/api/youtube-album?id=${R1}`)).status, 400);
  assert.deepEqual(youtubeCalls, ["fetchYouTubeArtistSections", "hasYouTubeApiKey"]);
  assert.deepEqual(calls, []);
});

test("following: old UC follows match MBID pages, store IDs and names only, and show catalog pictures", async () => {
  catalogMode();
  const followedAt = new Date("2026-03-01");
  const stored = {
    _id: "u1",
    followedArtists: ["Artist A"],
    followedArtistsMeta: [{ name: "Artist A", channelId: UC_A, thumbnail: "https://yt3.ggpht.com/old", followedAt }],
  };
  const followedList = await import("../src/utils/followedArtistsList.mjs");
  const route = load("../src/app/api/followedArtists/route.js", {
    "@/utils/trustedOrigin": { isTrustedRequestOrigin: () => true },
    "@/utils/userAccount": { getAuthenticatedAccount: async () => ({ userData: structuredClone(stored), email: "qa@example.com" }) },
    "@/models/UserData": { __esModule: true, default: {} },
    "@/utils/documentMutation.mjs": {
      mutateDocument: async (_model, _id, transform) => {
        const changes = transform(structuredClone(stored));
        if (changes) Object.assign(stored, changes);
        return structuredClone(stored);
      },
    },
    "@/utils/followedArtistsList.mjs": followedList,
  });
  const send = async (method, body) => (await route[method](new Request("http://localhost/api/followedArtists", { method, body: JSON.stringify(body) }))).json();

  const listed = await (await route.GET(new Request("http://localhost/api/followedArtists"))).json();
  assert.deepEqual(listed.artists, [{ name: "Artist A", channelId: A, thumbnail: thumb("aaaaaaaaaa3"), followedAt: followedAt.toISOString() }]);
  assert.equal(followedList.isArtistFollowed({ followedArtists: listed.data, followedArtistsMeta: listed.artists }, { name: "Artist A", channelId: A }), true);

  // Following again from the MBID page keeps one entry and rewrites the old ID.
  await send("POST", { name: "Artist A", channelId: A, thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg", followed: true });
  assert.deepEqual(stored.followedArtistsMeta, [{ name: "Artist A", channelId: A, thumbnail: "", followedAt }]);
  const added = await send("POST", { name: "Artist B", channelId: B, thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg", followed: true });
  assert.deepEqual(stored.followedArtistsMeta.map((artist) => [artist.channelId, artist.thumbnail]), [[A, ""], [B, ""]]);
  assert.deepEqual(added.artists.map((artist) => artist.thumbnail), [thumb("aaaaaaaaaa3"), thumb("bbbbbbbbbb1")]);
  // A stale page that still has the UC id can unfollow.
  await send("POST", { name: "Artist A", channelId: UC_A, followed: false });
  assert.deepEqual(stored.followedArtistsMeta.map((artist) => artist.channelId), [B]);
  assert.equal((await route.POST(new Request("http://localhost/api/followedArtists", { method: "POST", body: JSON.stringify({ name: "X", channelId: "evil" }) }))).status, 400);
  assert.deepEqual(youtubeCalls, []);
});

test("followed releases: last year's and this year's songs by followed artists that entered in the last 14 days, two per artist", async () => {
  catalogMode();
  const { loadFollowedReleases } = load("../src/utils/followedReleases.mjs");
  const userData = {
    followedArtists: ["Legacy"],
    followedArtistsMeta: [{ name: "Artist A", channelId: UC_A }, { name: "Artist B", channelId: B }, { name: "Gone", channelId: "UC" + "z".repeat(22) }],
  };
  const now = Date.UTC(2026, 11, 12);
  const releases = await loadFollowedReleases(userData, now);
  // June's song and the undated ones are not new: the query itself asks only for the last 14 days.
  assert.deepEqual(releases.map((release) => [release.id, release.channelId, release.publishedAt]), [
    ["bbbbbbbbbb1", B, "2026-12-10T08:00:00.000Z"],
  ]);
  assert.deepEqual(await loadFollowedReleases(userData, Date.UTC(2028, 0, 1)), []);
  // The bell: the song added two days ago is new.
  const { buildNotificationItems } = await import("../src/utils/accountNotifications.mjs");
  const bell = buildNotificationItems({ authenticated: true, releases, followedCount: 3, now }).items.filter((item) => item.type === "release");
  assert.deepEqual(bell.map((item) => [item.id, item.unread, item.createdAt]), [["release:bbbbbbbbbb1", true, "2026-12-10T08:00:00.000Z"]]);
  assert.deepEqual(youtubeCalls, []);
});

test("two catalog artists with the same name stay two search results", async () => {
  const { withoutDuplicateArtistChannels } = await import("../src/utils/artistNavigation.mjs");
  const us = { id: "5b11f4ce-a62d-471e-81fc-a69a8278c7da", title: "Nirvana" };
  const uk = { id: "9282c8b4-ca0b-4c6b-b7e3-4f7762dfc4d6", title: "Nirvana" };
  assert.deepEqual(withoutDuplicateArtistChannels([us, uk]), [us, uk]);
  const topic = { id: "UCaaaaaaaaaaaaaaaaaaaaaa", title: "Nirvana - Topic" };
  const official = { id: "UCbbbbbbbbbbbbbbbbbbbbbb", title: "Nirvana" };
  assert.deepEqual(withoutDuplicateArtistChannels([topic, official]), [official], "YouTube channels of one artist still merge");
});
