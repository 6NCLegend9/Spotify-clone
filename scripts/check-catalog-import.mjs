// End to end: scripts/catalog/import.mjs on a tiny MusicBrainz dump, dry run (no database), ListenBrainz stubbed.
// Run: node --test scripts/check-catalog-import.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const N = "\\N";
const nirvanaRecording = "5fb524f1-8cc8-4c04-a921-e34c0a911ea7";
const nirvanaDuplicate = "0c3a8e2d-6f2b-4b8e-9a3c-2f1d5e7b9a11"; // merged into nirvanaRecording by the canonical data
const unknownRecording = "00000000-0000-4000-8000-000000000000";
const rickRecording = "8f3471b5-7e6a-48da-86a9-c1c07a0f47ae";
const nevermindRemaster = "b52a8f31-b5ab-34e9-92f4-f5b7110220f0";
const nevermindOriginal = "1b022e01-4da6-387b-8658-8678046e4cef";
const whenevYouNeed = "a2e1c1b8-6a8b-4e5c-8a51-1f2d0c8b8b1a";

function dump(dir, tables) {
  mkdirSync(dir, { recursive: true });
  for (const [name, rows] of Object.entries(tables)) {
    writeFileSync(path.join(dir, name), rows.map((row) => row.map((value) => value ?? N).join("\t")).join("\n") + (rows.length ? "\n" : ""));
  }
}

// A stand-in for mongoose (not installed here): it keeps document ids per collection, records
// what the import does, and writes that to fake-db.json when the import exits.
const FAKE_MONGOOSE = `import { writeFileSync } from "node:fs";
const start = JSON.parse(process.env.FAKE_DB || "{}");
const collections = {};
const ops = [];
const state = (name) => (collections[name] ||= { untouched: new Set(start[name] || []), all: new Set(start[name] || []) });
process.on("exit", () => writeFileSync("fake-db.json", JSON.stringify({ ops,
  collections: Object.fromEntries(Object.entries(collections).map(([name, c]) => [name, [...c.all].sort()])) })));
class Schema { index() {} }
function model(name, schema, collectionName) {
  const c = state(collectionName);
  const touch = (id) => { c.untouched.delete(id); c.all.add(id); };
  return {
    collection: { collectionName, bulkWrite: async (writes) => { writes.forEach((w) => touch(w.updateOne.filter._id)); ops.push([collectionName, "upsert", writes.length]); } },
    createIndexes: async () => {},
    updateMany: async () => ({ modifiedCount: 0 }),
    bulkWrite: async (writes) => { writes.forEach((w) => touch(w.replaceOne.filter._id)); ops.push([collectionName, "replace", writes.length]); },
    countDocuments: async (filter = {}) => (filter.fetchedAt ? c.untouched.size : c.all.size),
    deleteMany: async (filter = {}) => {
      const gone = filter.fetchedAt ? [...c.untouched] : [...c.all].filter((id) => !filter._id.$nin.includes(id));
      gone.forEach((id) => { c.all.delete(id); c.untouched.delete(id); });
      ops.push([collectionName, "delete", gone.length]);
      return { deletedCount: gone.length };
    },
  };
}
const search = { listSearchIndexes: () => ({ toArray: async () => [] }), createSearchIndex: async () => {} };
const mongoose = { Schema, models: {}, model, connect: async () => {}, disconnect: async () => {}, connection: { db: { collection: () => search } } };
mongoose.connection.useDb = () => mongoose;
export default mongoose;
`;

function runImport({ env: extraEnv = {}, fakeDb, withSongs = true, allowFailure = false } = {}) {
  const work = mkdtempSync(path.join(tmpdir(), "catalog-import-"));
  try {
    dump(path.join(work, "core"), {
      link_type: [
        ["1", N, "0", "lt-1", "recording", "url", "free streaming"],
        ["2", N, "0", "lt-2", "artist", "url", "youtube"],
      ],
      link_attribute_type: [["5", N, "5", "0", "112054d5-e706-4dd8-99ea-09aabee36cd6", "video"]],
      url: [
        ["10", "u-10", "https://www.youtube.com/watch?v=hTWKbfoikeg"],
        ["11", "u-11", "https://www.youtube.com/channel/UCzGrOwm7O0ILY9h3Dq3RTPg"],
        ["12", "u-12", "https://youtu.be/dQw4w9WgXcQ"],
        ["13", "u-13", "https://youtu.be/nirvanaLive"],
      ],
      l_recording_url: withSongs ? [["1", "100", "1000", "10"], ["2", "101", "1001", "12"], ["3", "103", "1002", "13"]] : [],
      l_artist_url: [["1", "102", "500", "11"]],
      link: [
        ["100", "1", N, N, N, N, N, N, "1", "2020-01-01", "f"],
        ["101", "1", N, N, N, N, N, N, "0", "2020-01-01", "f"],
        ["102", "2", N, N, N, N, N, N, "0", "2020-01-01", "f"],
        ["103", "1", N, N, N, N, N, N, "0", "2020-01-01", "f"],
      ],
      link_attribute: [["100", "5", "2020-01-01"]],
      recording: [
        ["1000", nirvanaRecording, "Smells Like Teen Spirit", "50", "301000", "", "0", "2020-01-01", "t"],
        ["1001", rickRecording, "Never Gonna Give You Up", "51", "213000", "", "0", "2020-01-01", "t"],
        ["1002", nirvanaDuplicate, "Smells Like Teen Spirit", "50", "301000", "", "0", "2020-01-01", "f"],
      ],
      artist_credit_name: [["50", "0", "500", "Nirvana", ""], ["51", "0", "501", "Rick Astley", ""]],
      artist: [
        ["500", "5b11f4ce-a62d-471e-81fc-a69a8278c7da", "Nirvana", "Nirvana"],
        ["501", "db92a151-1ac2-438b-bc43-b82e149ddd50", "Rick Astley", "Astley, Rick"],
      ],
      artist_alias: [],
      genre: [["1", "g-1", "grunge"], ["2", "g-2", "pop"]],
      // release: id gid name artist_credit release_group; the canonical file points Nevermind at its 2011 remaster.
      release: [
        ["2000", nevermindRemaster, "Nevermind", "50", "300"],
        ["2001", nevermindOriginal, "Nevermind", "50", "300"],
        ["2002", whenevYouNeed, "Whenever You Need Somebody", "51", "301"],
      ],
      release_country: [
        ["2000", "222", "2011", N, N],
        ["2001", "222", "1991", "9", "24"],
        ["2001", "81", N, N, N],
      ],
      release_unknown_country: [["2002", "1987", N, N]],
    });
    dump(path.join(work, "derived"), {
      tag: [["7", "grunge", "1"], ["8", "pop", "1"]],
      artist_tag: [["500", "7", "5", "2020"], ["501", "8", "3", "2020"]],
    });
    const canonical = path.join(work, "canonical");
    mkdirSync(canonical);
    writeFileSync(path.join(canonical, "canonical_recording_redirect.csv"), [
      "recording_mbid,canonical_recording_mbid,canonical_release_mbid",
      `${nirvanaDuplicate},${nirvanaRecording},${nevermindRemaster}`,
    ].join("\n") + "\n");
    // AcousticBrainz feature CSVs as its dump code writes them (Python csv: header first, CRLF), one per tar.
    const acoustic = (part, header, rows) => {
      const dir = path.join(work, "acousticbrainz", part, "acousticbrainz-lowlevel-features-20220624");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `acousticbrainz-lowlevel-features-20220624-${part}.csv`), [header, ...rows].join("\r\n") + "\r\n");
    };
    acoustic("rhythm", "mbid,submission_offset,bpm,bpm_histogram_first_peak_bpm_mean,bpm_histogram_first_peak_bpm_median,bpm_histogram_second_peak_bpm_mean,bpm_histogram_second_peak_bpm_median,danceability,onset_rate", [
      `${nirvanaRecording},0,116.84,117,117,0,0,1.1,3.2`,
      `${nirvanaRecording},1,30.5,30,30,0,0,1.1,3.2`, // out of range: left out
      `${nirvanaDuplicate},0,117.5,117,117,0,0,1.1,3.2`,
      `${rickRecording},0,112.5,113,113,0,0,1.2,3.0`,
      `${rickRecording},1,114.5,113,113,0,0,1.2,3.0`,
      `${unknownRecording},0,99,99,99,0,0,1,3`,
    ]);
    acoustic("tonal", "mbid,submission_offset,key_key,key_scale,tuning_frequency,tuning_equal_tempered_deviation", [
      `${nirvanaRecording},0,Ab,major,440,0.1`,
      `${nirvanaRecording},1,F,minor,440,0.1`,
      `${nirvanaDuplicate},0,F,minor,440,0.1`,
      `${rickRecording},0,Db,major,440,0.1`,
      `${rickRecording},1,A#,minor,440,0.1`,
      `${unknownRecording},0,C,major,440,0.1`,
    ]);
    // Not tempo or key: logged with its header and skipped.
    acoustic("lowlevel", "mbid,submission_offset,average_loudness,dynamic_complexity,mfcc_zero_mean", [`${nirvanaRecording},0,0.9,3.1,-600`]);
    // The real header (Dec 2026): no year column.
    writeFileSync(path.join(canonical, "canonical_musicbrainz_data.csv"), [
      "id,artist_credit_id,artist_mbids,artist_credit_name,release_mbid,release_name,recording_mbid,recording_name,combined_lookup,score",
      `1,50,{5b11f4ce-a62d-471e-81fc-a69a8278c7da},Nirvana,${nevermindRemaster},Nevermind,${nirvanaRecording},Smells Like Teen Spirit,x,1`,
      `2,51,{db92a151-1ac2-438b-bc43-b82e149ddd50},Rick Astley,${whenevYouNeed},Whenever You Need Somebody,${rickRecording},Never Gonna Give You Up,x,2`,
    ].join("\n") + "\n");
    const stub = path.join(work, "listenbrainz-stub.mjs");
    writeFileSync(stub, `globalThis.fetch = async (url, init) => {
      if (!String(url).includes("/1/popularity/recording")) throw new Error("unexpected fetch " + url);
      if (process.env.POPULARITY_STATUS) return new Response("", { status: Number(process.env.POPULARITY_STATUS) });
      const mbids = JSON.parse(init.body).recording_mbids;
      return new Response(JSON.stringify(mbids.map((mbid, i) => ({ recording_mbid: mbid, total_user_count: 100 - i, total_listen_count: 1000 }))), { status: 200 });
    };\n`);
    const env = { ...process.env, ...extraEnv };
    if (!("MONGODB_URL" in extraEnv)) delete env.MONGODB_URL;
    if (fakeDb) {
      writeFileSync(path.join(work, "fake-mongoose.mjs"), FAKE_MONGOOSE);
      writeFileSync(path.join(work, "hooks.mjs"), `export async function resolve(specifier, context, next) {
        return specifier === "mongoose" ? { url: ${JSON.stringify(pathToFileURL(path.join(work, "fake-mongoose.mjs")).href)}, shortCircuit: true } : next(specifier, context);
      }\n`);
      writeFileSync(stub, `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(path.join(work, "hooks.mjs")).href)});\n${readFileSync(stub, "utf8")}`);
      Object.assign(env, { MONGODB_URL: "mongodb://fake.invalid/catalogtest", FAKE_DB: JSON.stringify(fakeDb) });
    }
    let log, status = 0;
    try {
      log = execFileSync(process.execPath, ["--import", pathToFileURL(stub).href, path.join(root, "scripts/catalog/import.mjs"), "core", "derived", "canonical", "acousticbrainz"], { cwd: work, env, stdio: "pipe" }).toString();
    } catch (error) {
      if (!allowFailure || typeof error.status !== "number") throw error;
      ({ status } = error);
      log = `${error.stdout}${error.stderr}`;
    }
    const db = fakeDb ? JSON.parse(readFileSync(path.join(work, "fake-db.json"), "utf8")) : null;
    return { report: JSON.parse(readFileSync(path.join(work, "catalog-import.json"), "utf8")), log, db, status };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("import dry run: songs, album years from release dates, decade lists, tempo and key", () => {
  const { report, log } = runImport();
  assert.equal(report.songs, 2);
  assert.equal(report.withAlbum, 2);
  assert.equal(report.withYear, 2);
  assert.equal(report.popularityError, "");
  const nirvana = report.sample.find((song) => song.mbid === nirvanaRecording);
  // The album year is the album's first release (1991), not the remaster the canonical file names (2011).
  assert.deepEqual(nirvana.album, { title: "Nevermind", mbid: nevermindRemaster, year: 1991 });
  assert.equal(report.sample.find((song) => song.mbid === rickRecording).album.year, 1987);
  assert.equal(nirvana._id, "hTWKbfoikeg");
  assert.equal(report.artistsWithChannel, 1);
  assert.ok(report.lists.includes("decade:1990s (1)"), report.lists.join(", "));
  assert.ok(report.lists.includes("decade:1980s (1)"), report.lists.join(", "));
  // The merged duplicate's video is an alternate, and its AcousticBrainz rows count for the song:
  // median of 116.84 and 117.5 (30.5 is out of range); F minor twice beats A-flat major once.
  assert.deepEqual(nirvana.alternates, ["nirvanaLive"]);
  assert.equal(nirvana.bpm, 117.2);
  assert.equal(nirvana.key, "4A");
  // Two submissions: the median is their mean; D-flat major and A-sharp minor tie, so the first seen wins.
  const rick = report.sample.find((song) => song.mbid === rickRecording);
  assert.equal(rick.bpm, 113.5);
  assert.equal(rick.key, "3B");
  assert.equal(report.withTempo, 2);
  assert.equal(report.withKey, 2);
  assert.match(log, /\| With tempo \| 2 \|/);
  assert.match(log, /lowlevel\.csv skipped.*Header: mbid,submission_offset,average_loudness/);
});

test("an empty MONGODB_URL (push runs get none) is a clean dry run", () => {
  const { report, log } = runImport({ env: { MONGODB_URL: "" } });
  assert.equal(report.written, false);
  assert.equal(report.songs, 2);
  assert.match(log, /\| Written to the database \| no \(dry run\) \|/);
});

test("a dry run fails when popularity stops or nothing is built", () => {
  const broken = runImport({ env: { POPULARITY_STATUS: "400" }, allowFailure: true });
  assert.equal(broken.status, 1);
  assert.match(broken.report.popularityError, /ListenBrainz popularity 400/);
  assert.match(broken.log, /dry run failed/);
  const empty = runImport({ withSongs: false, allowFailure: true });
  assert.deepEqual([empty.status, empty.report.songs], [1, 0]);
  assert.equal(runImport().status, 0);
});

test("the shrink guard compares with the catalog as it was before this run's upserts", () => {
  // Same size, all different songs: not a shrink, so the two stale songs and artists go.
  const { report, db } = runImport({ fakeDb: { catalogSongs: ["oldSong0001", "oldSong0002"], catalogArtists: ["old-artist-1", "old-artist-2"] } });
  assert.equal(report.written, true);
  assert.deepEqual([report.removedSongs, report.removedArtists], [2, 2]);
  assert.deepEqual(db.collections.catalogSongs, ["dQw4w9WgXcQ", "hTWKbfoikeg"]);
});

test("a run that builds no songs keeps the old catalog and the old lists", () => {
  const { report, db, log } = runImport({ withSongs: false, fakeDb: { catalogSongs: ["oldSong0001"], catalogLists: ["top", "genre:rock"] } });
  assert.equal(report.songs, 0);
  assert.equal(report.removedSongs, 0, "the 10% shrink guard keeps the songs");
  assert.deepEqual(db.collections.catalogLists, ["genre:rock", "top"]);
  assert.ok(!db.ops.some(([name]) => name === "catalogLists"), "no list is replaced or deleted");
  assert.match(log, /no lists built: the old lists are kept/);
});
