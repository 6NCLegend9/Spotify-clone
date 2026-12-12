// The real catalog reads (src/utils/catalog.mjs, catalogPlayback.mjs) against a disposable local MongoDB.
// Atlas Search (searchCatalog, searchArtists) is not here: a local MongoDB has no $search.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import ts from "typescript";
import CatalogSong from "../src/models/CatalogSong.js";
import CatalogArtist from "../src/models/CatalogArtist.js";
import CatalogList from "../src/models/CatalogList.js";
import * as catalogShape from "../src/utils/catalogShape.mjs";
import * as radioSeed from "../src/utils/radioSeed.mjs";
import * as transitions from "../src/utils/transitions.mjs";
import * as text from "../src/utils/text.js";

const uri = process.env.HAYKASA_TEST_MONGO_URI;
assert.ok(uri, "Set HAYKASA_TEST_MONGO_URI explicitly to a disposable loopback MongoDB.");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname), "Catalog database regressions are restricted to loopback.");

const mbid = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const [A, B, C, D, E, F, G, MISSING] = ["a", "b", "c", "d", "e", "f", "1", "9"].map(mbid);
const UC_A = "UCAlphaBandChannel000001";
const thumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

const artists = [
  // MISSING is a similar artist the catalog does not hold: it is left out, not an error.
  { _id: A, name: "Alpha Band", genres: ["rock"], popularity: 100, similar: [C, B, MISSING], youtubeChannelId: UC_A },
  { _id: B, name: "Bravo Duo", genres: ["pop"], popularity: 90, similar: [A] },
  { _id: C, name: "Charlie Trio", genres: ["indie"], popularity: 80 },
  { _id: D, name: "Delta Crew", genres: ["rock"], popularity: 70 },
  { _id: E, name: "Echo Singer", genres: ["rock"], popularity: 60 },
  { _id: F, name: "Foxtrot Five", genres: ["jazz"], popularity: 50 },
  { _id: G, name: "Golf Group", genres: ["pop"], popularity: 40 },
].map((artist) => ({ ...artist, fetchedAt: new Date() }));
const names = Object.fromEntries(artists.map((artist) => [artist._id, artist.name]));

// Every popularity is distinct, so "most popular first" has one right order.
const song = (_id, artist, title, popularity, genres, extra = {}) => ({
  _id, title, popularity, genres, artists: [{ name: names[artist], mbid: artist }], durationSec: 200,
  source: "musicbrainz", fetchedAt: new Date(), ...extra,
});
const songs = [
  song("alpha000001", A, "Seed Song", 900, ["rock"], {
    alternates: ["alphaalt001", "alphaalt002"], album: { title: "First Album", year: 2001 }, durationSec: 201,
  }),
  song("alpha000002", A, "Second Light", 800, ["rock"], { album: { title: "First Album", year: 2001 }, durationSec: 202 }),
  song("alpha000003", A, "Third Light", 700, ["rock"]),
  song("alpha000004", A, "Broken Bridge", 950, ["rock"], { dead: ["alpha000004"], broken: true }),
  song("alpha000005", A, "Fifth Light", 600, ["rock"]),
  song("alpha000006", A, "Sixth Light", 100, ["rock"]),
  song("bravo000001", B, "Paper Planes Tonight", 500, ["pop"]),
  song("bravo000002", B, "Quiet Harbor", 490, ["pop"]),
  song("bravo000003", B, "Silver Morning", 480, ["pop"]),
  song("bravo000009", B, "Bravo Broken Tune", 510, ["pop"], { dead: ["bravo000009"], broken: true }),
  song("charl000001", C, "Copper Sky", 470, ["indie"]),
  song("charl000002", C, "Distant Shore", 460, ["indie"]),
  song("charl000003", C, "Evening Bells", 450, ["indie"]),
  song("delta000001", D, "Engine Room", 300, ["rock"]),
  song("delta000002", D, "Glass Tower", 290, ["rock"]),
  song("delta000003", D, "Hollow Ground", 280, ["rock"]),
  song("delta000004", D, "Kettle Drum", 250, ["rock"]),
  song("echos000001", E, "Iron Garden", 270, ["rock"]),
  song("echos000002", E, "Jade River", 260, ["rock"]),
  // The main video is dead: pages play its first live alternate instead.
  song("foxtr000001", F, "Kind Of Late", 1000, ["jazz"], { alternates: ["foxtralt001", "foxtralt002"], dead: ["foxtr000001"] }),
  song("foxtr000002", F, "Lazy Sunday Morning", 150, ["jazz"]),
  song("foxtr000003", F, "Paper Moon Waltz", 140, ["jazz"]),
  song("golfg000001", G, "Major Chords", 990, ["pop"]),
  song("golfg000002", G, "Neon Lights", 980, ["pop"]),
  song("golfg000003", G, "Open Window", 970, ["pop"]),
  song("orphn000001", A, "No Credits Here", 10, [], { artists: [{ name: "Unknown Artist" }] }),
  // A rock duet credited to Alpha Band first: in radio it counts as Alpha Band, not as a new "Alpha Band, Bravo Duo" artist.
  song("duets000001", A, "Twin Flame", 5, ["rock"], { artists: [{ name: "Alpha Band", mbid: A }, { name: "Bravo Duo", mbid: B }] }),
];
const lists = [
  { _id: "top", title: "Top songs", kind: "top", songs: ["foxtr000001", "alpha000004", "golfg000001", "alphaalt001", "alpha000001"] },
  { _id: "genre:rock", title: "Rock", kind: "genre", songs: ["delta000001", "zzzzzzzzzzz", "alpha000002", "alphaalt002"] },
  { _id: "decade:2000s", title: "2000s", kind: "decade", songs: [] },
];

let connection, catalog, playback;
// No network in this file: YouTube's oEmbed is stubbed below ("oembed00001" plays, any other video is unavailable).
globalThis.fetch = async (url) => assert.fail(`unexpected network call: ${url}`);
const oembedCalls = [];
const lookedUp = () => oembedCalls.splice(0).flat();
const oembedTrack = (id) => ({ id, title: "Title from oEmbed", channel: "Uploader", channelId: "", description: "", publishedAt: "", thumbnail: thumb(id), duration: 0 });
const oembedTracks = async (ids) => (oembedCalls.push(ids), ids.filter((id) => id === "oembed00001").map(oembedTrack));
const esm = (value) => ({ __esModule: true, default: value });

// Loads a real source file, with every "@/..." import supplied by the test.
function load(file, dependencies) {
  const source = new URL(file, import.meta.url);
  const realRequire = createRequire(source);
  const compiled = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const output = { exports: {} };
  new Function("require", "module", "exports", compiled)((name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name.startsWith("@/") || name.startsWith("next")) throw new Error(`${file} imports ${name}, which the test does not supply`);
    return realRequire(name);
  }, output, output.exports);
  return output.exports;
}

before(async () => {
  connection = await mongoose.createConnection(uri, { dbName: `haykasa_catalog_${randomUUID().replaceAll("-", "")}` }).asPromise();
  const Songs = connection.model("CatalogSongDb", CatalogSong.schema, "catalogSongs");
  const Artists = connection.model("CatalogArtistDb", CatalogArtist.schema, "catalogArtists");
  const Lists = connection.model("CatalogListDb", CatalogList.schema, "catalogLists");
  // The real indexes, so queries run as they do in production; insertMany validates every seed against the schemas.
  await Promise.all([Songs.init(), Artists.init(), Lists.init()]);
  await Promise.all([Songs.insertMany(songs), Artists.insertMany(artists), Lists.insertMany(lists)]);
  const shared = { "@/utils/dbconnect": esm(async () => {}), "@/utils/catalogShape.mjs": catalogShape };
  catalog = load("../src/utils/catalog.mjs", {
    ...shared,
    "@/models/CatalogSong": esm(Songs),
    "@/models/CatalogArtist": esm(Artists),
    "@/models/CatalogList": esm(Lists),
    "@/utils/radioSeed.mjs": radioSeed,
    "@/utils/transitions.mjs": transitions,
    "@/utils/text": text,
  });
  playback = load("../src/utils/catalogPlayback.mjs", { ...shared, "@/models/CatalogSong": esm(Songs), "@/utils/catalog.mjs": { ...catalog, oembedTracks } });
});
after(async () => {
  await connection?.db.dropDatabase();
  await connection?.close();
});

const ids = (tracks) => tracks.map((track) => track.id);

test("getSongs returns songs in the order asked, an alternate as the ID asked, and skips unknown or invalid IDs", async () => {
  const tracks = await catalog.getSongs([
    "alpha000003", "alphaalt001", "zzzzzzzzzzz", "short", null, 42, { $gt: "" }, "alpha0000020", "<script>xx>", "alpha000002", "alpha000003",
  ]);
  assert.deepEqual(ids(tracks), ["alpha000003", "alphaalt001", "alpha000002"]);
  assert.deepEqual(tracks[2], {
    id: "alpha000002", title: "Second Light", channel: "Alpha Band", channelId: A, artists: [{ name: "Alpha Band", channelId: A }],
    description: "First Album", publishedAt: "2001", thumbnail: thumb("alpha000002"), duration: 202,
  });
  assert.equal(tracks[1].title, "Seed Song", "an alternate shows the song it belongs to");
  assert.equal(tracks[1].thumbnail, thumb("alphaalt001"), "and the picture of the video asked for");
  assert.deepEqual(await catalog.getSongs([]), []);
  assert.deepEqual(await catalog.getSongs(undefined), []);
});

test("getSongs reads at most 200 distinct IDs, counted after duplicates are removed", async () => {
  const unknown = Array.from({ length: 199 }, (_, index) => `u${String(index).padStart(10, "0")}`);
  assert.deepEqual(ids(await catalog.getSongs([...unknown, "alpha000002", "alpha000003"])), ["alpha000002"]);
  assert.deepEqual(ids(await catalog.getSongs([...Array(300).fill("alpha000003"), "alpha000002"])), ["alpha000003", "alpha000002"]);
});

test("radio plays the seed artist, then similar artists, then the genre, without the seed or broken songs", async () => {
  const tracks = await catalog.radio("alpha000001");
  // One more song by the seed artist, then similar artists most similar first (Charlie, then the more popular Bravo),
  // then rock (Delta, Echo); no jazz or pop. The rock duet "Twin Flame" is Alpha Band's, who already played.
  assert.deepEqual(ids(tracks), [
    "alpha000002", "charl000001", "bravo000001", "delta000001", "charl000002", "bravo000002", "delta000002", "echos000001", "echos000002",
  ]);
  assert.deepEqual(ids(await catalog.radio("alphaalt001")), ids(tracks), "a seed that is an alternate plays its song's radio");
  assert.deepEqual(ids(await catalog.radio("alpha000001", { limit: 3 })), ["alpha000002", "charl000001", "bravo000001"]);
});

test("radio keeps variety and leaves out songs the listener already has, even as another upload", async () => {
  const tracks = await catalog.radio("alpha000001");
  const channels = tracks.map((track) => track.channel);
  assert.equal(channels.filter((channel) => channel === "Alpha Band").length, 1, "the seed artist plays once");
  for (const channel of new Set(channels)) assert.ok(channels.filter((other) => other === channel).length <= 2, `${channel} plays at most twice`);
  // Artists are spaced out while others remain; only the last pick (Echo after Echo) has no one else left.
  channels.slice(1, -1).forEach((channel, index) => assert.notEqual(channel, channels[index], "no artist twice in a row"));
  const queued = { id: "xxxxxxxxxxx", title: "Paper Planes Tonight (Official Video)", channel: "Bravo Duo VEVO" };
  assert.deepEqual(ids(await catalog.radio("alpha000001", { excludeTracks: [queued] })), [
    "alpha000002", "charl000001", "bravo000002", "delta000001", "charl000002", "bravo000003", "delta000002", "echos000001", "echos000002",
  ]);
});

test("radio after a duet caps its first credited artist at one song", async () => {
  const tracks = await catalog.radio("duets000001");
  // The duet is rock, so rock (Delta, Echo) follows the similar artists; Alpha Band still plays once.
  assert.deepEqual(ids(tracks), [
    "alpha000001", "charl000001", "bravo000001", "delta000001", "charl000002", "bravo000002", "delta000002", "echos000001", "echos000002",
  ]);
  assert.equal(tracks.filter((track) => track.channel === "Alpha Band").length, 1);
});

test("radio is empty for an unknown or invalid seed, or a song with no artist ID and no genre", async () => {
  assert.deepEqual(await catalog.radio("zzzzzzzzzzz"), []);
  assert.deepEqual(await catalog.radio("bad"), []);
  assert.deepEqual(await catalog.radio(undefined), []);
  assert.deepEqual(await catalog.radio("orphn000001"), []);
});

test("artistPage finds an artist by MusicBrainz ID or old channel ID, with its top playable songs and similar artists", async () => {
  const page = await catalog.artistPage(A);
  assert.deepEqual(page.artist, { id: A, name: "Alpha Band", genres: ["rock"], thumbnail: thumb("alpha000001") });
  assert.deepEqual(ids(page.tracks), ["alpha000001", "alpha000002", "alpha000003", "alpha000005", "alpha000006", "duets000001"], "most popular first, broken left out");
  assert.equal(page.tracks[0].description, "First Album");
  assert.deepEqual(page.similar, [{ id: C, name: "Charlie Trio" }, { id: B, name: "Bravo Duo" }], "most similar first, unknown artists left out");
  assert.deepEqual(await catalog.artistPage(UC_A), page, "old /artist/UC... links open the same page");
  assert.deepEqual(ids((await catalog.artistPage(A, { limit: 2 })).tracks), ["alpha000001", "alpha000002"]);
  const fox = await catalog.artistPage(F);
  assert.deepEqual(ids(fox.tracks), ["foxtralt001", "foxtr000002", "foxtr000003"], "a dead main video plays its alternate");
  assert.equal(fox.artist.thumbnail, thumb("foxtralt001"));
  assert.deepEqual(fox.similar, []);
});

test("artistPage is null for unknown or malformed IDs", async () => {
  assert.equal(await catalog.artistPage(mbid("2")), null);
  assert.equal(await catalog.artistPage("UCUnknownChannel00000001"), null);
  assert.equal(await catalog.artistPage("UCtooShort"), null);
  assert.equal(await catalog.artistPage("Alpha Band"), null);
  assert.equal(await catalog.artistPage(undefined), null);
});

test("getList returns a nightly list in list order, each song once by its playable video, without missing or broken songs", async () => {
  const list = await catalog.getList("genre:rock");
  // "alphaalt002" is now an alternate of the seed song, which plays from its main video.
  assert.deepEqual({ ...list, tracks: ids(list.tracks) }, { id: "genre:rock", title: "Rock", kind: "genre", tracks: ["delta000001", "alpha000002", "alpha000001"] });
  assert.equal(list.tracks[2].title, "Seed Song");
  // A dead main video plays its alternate, a broken song is left out, and a song listed twice (by alternate and main ID) shows once.
  assert.deepEqual(ids((await catalog.getList("top")).tracks), ["foxtralt001", "golfg000001", "alpha000001"]);
  assert.deepEqual(await catalog.getList("decade:2000s"), { id: "decade:2000s", title: "2000s", kind: "decade", tracks: [] });
  assert.equal(await catalog.getList("genre:jazz"), null);
  for (const slug of ["Top", "../top", "top songs", "x".repeat(61), "", undefined]) assert.equal(await catalog.getList(slug), null, String(slug));
});

test("songAlternates offers the song's other videos, never a dead one or the one asked", async () => {
  const fromMain = await playback.songAlternates("alpha000001");
  assert.deepEqual(ids(fromMain), ["alphaalt001", "alphaalt002"]);
  assert.deepEqual(fromMain.map((track) => [track.title, track.thumbnail]), [["Seed Song", thumb("alphaalt001")], ["Seed Song", thumb("alphaalt002")]]);
  assert.deepEqual(ids(await playback.songAlternates("alphaalt002")), ["alpha000001", "alphaalt001"], "the main video comes first");
  assert.deepEqual(ids(await playback.songAlternates("foxtr000001")), ["foxtralt001", "foxtralt002"]);
  assert.deepEqual(ids(await playback.songAlternates("foxtralt001")), ["foxtralt002"], "the dead main video is skipped");
  assert.deepEqual(await playback.songAlternates("alpha000004"), [], "a broken song has nothing left to play");
  assert.deepEqual(await playback.songAlternates("zzzzzzzzzzz"), []);
});

test("trackRef keeps only IDs, queue data and play time", () => {
  assert.deepEqual(playback.trackRef({
    id: "alpha000002", title: "Uploaded title", channel: "Uploader", thumbnail: "https://example.com/x.jpg", duration: 3,
    queueEntryId: "q-1", queueSource: "radio", source: "jam", playedAt: "2026-12-01T10:00:00.000Z",
  }), { id: "alpha000002", queueEntryId: "q-1", queueSource: "radio", source: "jam", playedAt: "2026-12-01T10:00:00.000Z" });
  assert.deepEqual(playback.trackRef({ id: "alpha000002", title: "x" }), { id: "alpha000002" });
  assert.equal(playback.trackRef({ title: "no id" }), null);
  assert.equal(playback.trackRef(null), null);
});

test("withCatalogDetails fills stored references from the catalog, then oEmbed, and keeps what older entries stored", async () => {
  const playedAt = "2026-12-01T10:00:00.000Z";
  const legacy = { id: "legacy00001", title: "Legacy title", channel: "Legacy channel", thumbnail: thumb("legacy00001"), playedAt };
  lookedUp();
  const shown = await playback.withCatalogDetails([
    playback.trackRef({ id: "alpha000002", title: "Old upload title", thumbnail: "https://example.com/old.jpg", playedAt }),
    legacy,
    null,
    { title: "no id" },
    { id: "alphaalt001", queueEntryId: "q-2", title: "Stale stored title" },
    { id: "oembed00001", playedAt },
    { id: "gone0000001", playedAt },
  ]);
  assert.deepEqual(shown, [
    { ...(await catalog.getSongs(["alpha000002"]))[0], playedAt },
    legacy,
    { ...(await catalog.getSongs(["alphaalt001"]))[0], queueEntryId: "q-2" },
    { ...oembedTrack("oembed00001"), playedAt },
    { id: "gone0000001", playedAt },
  ]);
  assert.equal(shown[0].title, "Second Light", "the catalog's title replaces the stored one");
  assert.equal(shown[2].title, "Seed Song");
  assert.deepEqual(lookedUp(), ["oembed00001", "gone0000001"], "oEmbed only for songs the catalog lacks and nothing stored a title for");
  assert.deepEqual(await playback.withCatalogDetails(null), []);
  assert.deepEqual(await playback.withCatalogDetails([]), []);
});

test("withCatalogDetails with missingOnly looks up only entries stored without a title", async () => {
  const legacy = { id: "legacy00001", title: "Legacy title" };
  lookedUp();
  const shown = await playback.withCatalogDetails(
    [{ id: "alpha000002", title: "Stored title" }, { id: "alpha000003" }, legacy, { id: "oembed00001" }],
    { missingOnly: true },
  );
  assert.deepEqual(shown.map((track) => track.title), ["Stored title", "Third Light", "Legacy title", "Title from oEmbed"]);
  assert.deepEqual(lookedUp(), ["oembed00001"]);
  const titled = [{ id: "alpha000002", title: "Stored title" }, legacy];
  assert.deepEqual(await playback.withCatalogDetails(titled, { missingOnly: true }), titled);
  assert.deepEqual(lookedUp(), [], "nothing is looked up when every entry has a title");
});
