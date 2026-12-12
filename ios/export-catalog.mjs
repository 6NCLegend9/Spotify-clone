// Read only public music metadata. The app never receives a database connection string.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { resolveMongoConnectionUrl } from "../src/utils/mongoSrvUrl.mjs";
import { playableId } from "../src/utils/catalogShape.mjs";

const dir = fileURLToPath(new URL("./HeyKasa/Resources/Catalog/", import.meta.url));
mkdirSync(dir, {recursive: true});
const staging = fileURLToPath(new URL("./build/Catalog-" + process.pid + ".tmp", import.meta.url));
mkdirSync(new URL("./build/", import.meta.url), {recursive: true});
const video = /^[A-Za-z0-9_-]{11}$/;
const clean = value => typeof value === "string" ? value.replaceAll("\0", "").trim() : "";
let client, out;
try {
  const uri = await resolveMongoConnectionUrl(process.env.MONGODB_URL || process.env.MONGODB_URI);
  client = new mongoose.mongo.MongoClient(uri, {
    family: 4, maxPoolSize: 2, serverSelectionTimeoutMS: 12000, socketTimeoutMS: 35000, compressors: ["zlib"],
  });
  const db = client.db(process.env.CATALOG_DB_NAME?.trim() || process.env.DB_NAME?.trim() || undefined);
  const lists = await db.collection("catalogLists").find({}, {projection:{title:1,kind:1,songs:1}}).toArray();
  const listed = new Set(lists.flatMap(x=>x.songs));
  const refs = new Map();
  const artists = new Map();
  // Read in stable ID order. A dropped cursor can restart at the last received row.
  const rows = [];
  const filter = {broken:{$ne:true},source:{$in:["musicbrainz","wikidata"]}};
  const collection = db.collection("catalogSongs");
  const total = await collection.countDocuments(filter, {maxTimeMS:30000});
  let retries = 0;
  for (;;) {
    const last = rows.at(-1)?._id;
    const batch = retries ? 400 : 1200;
    const cursor = collection.find(last ? {...filter,_id:{$gt:last}} : filter,
      {projection:{title:1,"artists.name":1,"artists.mbid":1,durationSec:1,alternates:1,dead:1,popularity:1}})
      .sort({_id:1}).batchSize(batch);
    try {
      for await (const row of cursor) {
        rows.push(row);
        if (rows.length % 10000 === 0) console.log("Read",rows.length,"of",total);
      }
      break;
    } catch (e) {
      if (e.name !== "MongoNetworkTimeoutError" && e.name !== "MongoNetworkError" && e.code !== 43) throw e;
      retries = last === rows.at(-1)?._id ? retries+1 : 1;
      if (retries > 5) throw e;
      console.log("Resuming after",rows.length,"songs");
    }
  }
  if (rows.length < total) throw new Error("Incomplete read");
  rows.sort((a,b)=>(b.popularity||0)-(a.popularity||0));
  out = new DatabaseSync(staging);
  out.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA user_version=1");
  out.exec([
    "BEGIN",
    "CREATE TABLE songs (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, channel TEXT, duration INTEGER, artist INTEGER)",
    "CREATE TABLE artists (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, cover TEXT)",
    "CREATE TABLE credits (artist INTEGER, song INTEGER, PRIMARY KEY (artist,song)) WITHOUT ROWID",
    "CREATE TABLE lists (id TEXT PRIMARY KEY, title TEXT, kind TEXT, cover TEXT) WITHOUT ROWID",
    "CREATE TABLE entries (list TEXT, position INTEGER, song INTEGER, PRIMARY KEY (list,position)) WITHOUT ROWID",
  ].join(";"));
  const addSong = out.prepare("INSERT OR IGNORE INTO songs VALUES (NULL,?,?,?,?,?)");
  const addArtist = out.prepare("INSERT INTO artists VALUES (NULL,?,?,?)");
  const credit = out.prepare("INSERT OR IGNORE INTO credits VALUES (?,?)");
  const addList = out.prepare("INSERT INTO lists VALUES (?,?,?,?)");
  const entry = out.prepare("INSERT INTO entries VALUES (?,?,?)");
  let count = 0;
  // Incrementing row IDs put the most popular matching recordings first.
  for (const row of rows) {
    const id = playableId(row), title = clean(row.title);
    if (!video.test(id) || !title || row.dead?.includes(id)) continue;
    const people = (row.artists ?? []).filter(x=>clean(x.name));
    const credits = people.map(a=>{
      const name = clean(a.name);
      const key = clean(a.mbid) || "name:" + name.toLowerCase();
      if (!artists.has(key)) artists.set(key, addArtist.run(key,name,id).lastInsertRowid);
      return artists.get(key);
    });
    const added = addSong.run(id,title,people.map(a=>clean(a.name)).join(", "),Number(row.durationSec)||0,credits[0]??null);
    if (!added.changes) continue;
    for (const n of credits) credit.run(n, added.lastInsertRowid);
    for (const key of [row._id,...(row.alternates ?? [])]) {
      if (listed.has(key) && (key===row._id || !refs.has(key))) refs.set(key,{id,n:added.lastInsertRowid});
    }
    if (++count % 50000 === 0) console.log("Indexed",count);
  }
  if (!count) throw new Error("Empty catalog");
  let listCount = 0;
  for (const list of lists) {
    const ordered = new Map();
    for (const key of list.songs) {
      const match = refs.get(key);
      if (match) ordered.set(match.n, match.id);
    }
    if (!ordered.size) continue;
    addList.run(list._id,clean(list.title),list.kind,ordered.values().next().value);
    let i=0;
    for (const n of ordered.keys()) entry.run(list._id,i++,n);
    listCount++;
  }
  for (const [table, fields] of [["songs","title,channel"],["artists","name"]]) {
    const idx = table + "_fts";
    out.exec("CREATE VIRTUAL TABLE "+idx+" USING fts5("+fields+", content='"+table+"', content_rowid='n', tokenize='unicode61 remove_diacritics 2')");
    out.exec("INSERT INTO "+idx+"("+idx+") VALUES('rebuild')");
    out.exec("INSERT INTO "+idx+"("+idx+") VALUES('optimize')");
  }
  out.exec("COMMIT");
  if (out.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("Invalid catalog");
  out.close();
  out = null;
  renameSync(staging, dir+"Catalog.sqlite");
  console.log("Saved",count,"songs,",artists.size,"artists and",listCount,"lists.");
} catch (error) {
  console.error("Catalog export failed",error.name,error.code||"",error.errcode||"");
  process.exitCode=1;
} finally {
  out?.close();
  rmSync(staging,{force:true});
  await client?.close();
}
