// Rebuild with discogs.py first. This command is offline unless --apply is explicit.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import mongoose from "mongoose";
import CatalogSong from "../../src/models/CatalogSong.js";
import CatalogArtist from "../../src/models/CatalogArtist.js";
import { resolveMongoConnectionUrl } from "../../src/utils/mongoSrvUrl.mjs";

const relative = (name) => new URL(name, import.meta.url);
const creditsSha = "8a405e98215dcaf832b902f4dcef1161412a0f305abb268ea432280f56e2b268";
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");

export function credits() {
  const packed = readFileSync(relative("credits-20261214.json.gz"));
  if (digest(packed) !== creditsSha) throw new Error("Credits checksum mismatch");
  const { profiles, wikidata } = JSON.parse(gunzipSync(packed));
  const artists = new Map(Object.entries(profiles).map(([_id, [name, genres, songCount]]) => [
    _id, { _id, name, genres, aliases: [], popularity: 0, songCount, similar: [] },
  ]));
  const songs = wikidata.map(([, , _id, title, names, year, durationSec, genres]) => ({
    _id, title, artists: names.map(([name, mbid]) => (mbid ? { name, mbid } : { name })),
    album: { year }, ...(durationSec ? { durationSec } : {}), genres, source: "wikidata",
    popularity: 0, dead: [], broken: false, alternates: [], isVideo: true,
  }));
  return { artists, songs };
}

// Pin the verified bytes in memory for both passes. A changed file must never
// swap in unvalidated rows between the checksum, validation and insert steps.
function* songsFrom(bytes, extra) {
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(10, start);
    if (end < 0) throw new Error("Incomplete NDJSON record");
    const song = JSON.parse(bytes.toString("utf8", start, end));
    if (song.source !== "discogs" || !Number.isSafeInteger(song.discogsMasterId)) {
      throw new Error("Unexpected Discogs row");
    }
    yield song;
    start = end + 1;
  }
  yield* extra;
}

export async function preflight(filename, lock, includeWikidata) {
  const bytes = readFileSync(filename);
  if (digest(bytes) !== lock.songsSha256) throw new Error("Songs checksum mismatch");

  const { artists, songs } = credits();
  const extra = includeWikidata ? songs : [];
  const profiles = new Map();
  const ids = new Set();
  const fetchedAt = new Date();
  let dated = 0;
  for (const song of songsFrom(bytes, extra)) {
    if (ids.has(song._id)) throw new Error("Duplicate video ID");
    ids.add(song._id);
    const error = new CatalogSong({ ...song, fetchedAt }).validateSync();
    if (error) throw error;
    if (song.album?.year) dated++;
    for (const { mbid } of song.artists) {
      if (artists.has(mbid)) profiles.set(mbid, artists.get(mbid));
    }
  }
  if (ids.size !== lock.count + extra.length) throw new Error("Unexpected song count");
  for (const artist of profiles.values()) {
    const error = new CatalogArtist(artist).validateSync();
    if (error) throw error;
  }
  return { count: ids.size, dated, profiles: [...profiles.values()], extra, bytes };
}

// Never replace records, playback flags, artist statistics, or a user's requested song.
// Repeating a run skips rows already present, including alternate video IDs.
export async function insertMissing(collection, rows, isSong, now) {
  const ids = rows.map((row) => row._id);
  const primary = { _id: { $in: ids } };
  const filter = isSong ? { $or: [primary, { alternates: { $in: ids } }] } : primary;
  const projection = isSong ? { _id: 1, alternates: 1 } : { _id: 1 };
  const found = new Set();
  for await (const row of collection.find(filter, { projection })) {
    found.add(row._id);
    for (const alternate of row.alternates || []) found.add(alternate);
  }
  const missing = rows.filter((row) => !found.has(row._id));
  if (!missing.length) return 0;
  const docs = missing.map((row) => ({
    ...row, createdAt: now, updatedAt: now, ...(isSong ? { fetchedAt: now } : {}),
  }));
  const result = await collection.insertMany(docs, { ordered: true, writeConcern: { w: "majority" } });
  const count = await collection.countDocuments({ _id: { $in: missing.map((row) => row._id) } });
  if (result.insertedCount !== missing.length || count !== missing.length) {
    throw new Error("Insert verification failed");
  }
  return missing.length;
}

async function apply(plan) {
  const url = process.env.MONGODB_URL;
  const dbName = process.env.CATALOG_DB_NAME?.trim() || process.env.DB_NAME?.trim();
  if (!url || !dbName) throw new Error("--apply requires MONGODB_URL and an explicit database name");
  const client = new mongoose.mongo.MongoClient(await resolveMongoConnectionUrl(url), {
    appName: "HeyKasaDiscogsImport", compressors: ["zlib"], maxPoolSize: 3,
  });
  const db = client.db(dbName);
  const now = new Date();
  const size = 300;
  async function write(collection, rows, isSong) {
    const start = Date.now();
    const n = await insertMissing(collection, rows, isSong, now);
    await pause(Math.max(0, (n / size) * 1000 - (Date.now() - start)));
    return n;
  }
  let profiles = 0, inserted = 0, processed = 0;
  try {
    await client.connect();
    for (let i = 0; i < plan.profiles.length; i += size) {
      profiles += await write(db.collection("catalogArtists"), plan.profiles.slice(i, i + size), false);
    }
    const batch = [];
    for (const song of songsFrom(plan.bytes, plan.extra)) {
      batch.push(song);
      processed++;
      if (batch.length === size || processed === plan.count) {
        inserted += await write(db.collection("catalogSongs"), batch, true);
        batch.length = 0;
      }
      if (processed % 30000 === 0) console.log({ processed, inserted });
    }
    if (processed !== plan.count) throw new Error("Input changed during import");
    console.log({ newProfiles: profiles, inserted, skipped: processed - inserted });
  } finally {
    await client.close();
  }
}

async function main([filename, ...flags]) {
  if (!filename || filename.startsWith("-") || flags.some((f) => !["--apply", "--with-wikidata"].includes(f))) {
    throw new Error("Usage: node scripts/catalog/import-discogs.mjs songs.ndjson [--with-wikidata] [--apply]");
  }
  const lock = JSON.parse(readFileSync(relative("discogs-20261201.json")));
  const plan = await preflight(filename, lock, flags.includes("--with-wikidata"));
  console.log({ discogs: lock.count, wikidata: plan.extra.length, dated: plan.dated, profiles: plan.profiles.length });
  if (flags.includes("--apply")) await apply(plan);
  else console.log("Dry run complete. No database connection was opened.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[private]"));
    process.exitCode = 1;
  });
}
