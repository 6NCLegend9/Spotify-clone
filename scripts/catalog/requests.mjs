// Nightly. Needs MONGODB_URL; YOUTUBE_API_KEY is optional.
//   1. Retention, first so nothing later in the night can skip it. Songs found through the YouTube API
//      (policy III.E.4: 30 days) are refreshed with videos.list after 25 days or removed, and any still
//      older than 29 days are removed whatever happened. Requests answered over 30 days ago are deleted.
//   2. "Request this song": open requests, oldest first, not tried in the last 7 days, 300 a night.
//      MusicBrainz search (CC0, 1 request a second) for a recording with a YouTube link; otherwise the
//      official YouTube search (its search.list pool is 100 calls a day; 3 per user a night).
//   3. Library songs the catalog lacks (queued by /api/youtube-videos): music videos YouTube embeds
//      become youtube-api songs, so step 1 keeps them within the 30 days.
//   4. Similar artists for radio from ListenBrainz (CC0), most popular artists first, every 30 days.
import mongoose from "mongoose";
import CatalogArtist from "../../src/models/CatalogArtist.js";
import CatalogMiss from "../../src/models/CatalogMiss.js";
import CatalogSong from "../../src/models/CatalogSong.js";
import SongRequest from "../../src/models/SongRequest.js";
import { cleanArtist, cleanTitle } from "../../src/utils/text.js";
import { isoSeconds, recordingVideos, refreshBefore, wordMatch, words } from "./catalogBuild.mjs";
import { youtubeVideoId } from "./youtubeLinks.mjs";

if (!process.env.MONGODB_URL) {
  console.log("No MONGODB_URL: nothing to do.");
  process.exit(0);
}
const USER_AGENT = "HeyKasa-catalog-requests/1.0 (https://github.com/6NCLegend9/Spotify-clone)";
const YOUTUBE_KEY = process.env.YOUTUBE_API_KEY || "";
// A count from the environment: unset or invalid gives the default, and 0 means none.
function setting(name, fallback) {
  const value = Number(process.env[name] || fallback);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}
let youtubeSearches = setting("CATALOG_YOUTUBE_SEARCHES", 80);
const YOUTUBE_PER_USER = 3; // YouTube searches one user's requests may use a night
const MATCH = 0.8; // share of the request's words the found song must contain
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The algorithm listenbrainz.org's own artist pages use (listenbrainz/webserver/views/entity_pages.py).
const SIMILAR_ALGORITHM = "session_based_days_7500_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30";
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (value, max) => String(value || "").trim().slice(0, max);
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
// The schema holds 1 second to 24 hours; other lengths (day-long streams, bad data) are left out.
const duration = (seconds) => (seconds >= 1 && seconds <= 86_400 ? { durationSec: seconds } : {});
// The artist of a YouTube channel: "Name - Topic" and "NameVEVO" are Name.
const channelArtist = (channelTitle) => cleanArtist(channelTitle || "").replace(/vevo$/i, "").trim();
// What a youtube-api song keeps from a videos.list item.
const youtubeFields = (item) => ({
  title: clip(cleanTitle(item.snippet?.title || ""), 300) || "Untitled",
  artists: [{ name: clip(channelArtist(item.snippet?.channelTitle), 200) || "Unknown artist" }],
  ...duration(isoSeconds(item.contentDetails?.duration)),
});

async function getJson(url, init = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (response?.ok) return response.json().catch(() => null); // a garbled answer is a failure too
    if (response && ![429, 500, 502, 503, 504].includes(response.status)) {
      if (response.status === 403 && url.includes("googleapis")) youtubeSearches = 0; // quota spent
      return null;
    }
    await sleep(2000 * (attempt + 1));
  }
  return null;
}

// At most one request a second to each open-data service.
const lastCall = {};
async function paced(service, url, init) {
  await sleep(Math.max(0, (lastCall[service] || 0) + 1100 - Date.now()));
  lastCall[service] = Date.now();
  return getJson(url, init);
}
const musicbrainz = (path) => paced("musicbrainz", `https://musicbrainz.org/ws/2/${path}`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });

async function listeners(mbid) {
  const data = await getJson("https://api.listenbrainz.org/1/popularity/recording", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ recording_mbids: [mbid] }),
  });
  return Number(data?.[0]?.total_user_count) || 0;
}

// fromMusicBrainz and fromYouTube answer with a found song, null when there is none, or undefined
// when it could not be checked tonight (the request stays open).
let musicbrainzDown = false;
async function fromMusicBrainz(query) {
  const terms = words(query).join(" ");
  if (!terms) return null;
  const found = await musicbrainz(`recording?fmt=json&limit=25&query=${encodeURIComponent(`recording:(${terms}) OR artist:(${terms})`)}`);
  if (!found) {
    musicbrainzDown = true;
    return undefined;
  }
  const candidates = (found.recordings || [])
    .map((recording) => ({ recording, match: wordMatch(query, `${recording.title} ${(recording["artist-credit"] || []).map((credit) => credit.name).join(" ")}`) }))
    .filter((candidate) => candidate.match >= MATCH)
    .sort((a, b) => b.match - a.match || (b.recording.score || 0) - (a.recording.score || 0))
    .slice(0, 3);
  for (const { recording: hit } of candidates) {
    const recording = await musicbrainz(`recording/${hit.id}?fmt=json&inc=url-rels+artist-credits+releases`);
    if (!recording) return undefined;
    const videos = recordingVideos(recording.relations, youtubeVideoId);
    if (!videos.length) continue;
    // The album: the official release of the first-release date, otherwise the earliest release.
    const first = recording["first-release-date"];
    const releases = [...(recording.releases || [])].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
    const release = releases.find((item) => item.status === "Official" && first && item.date === first) || releases[0];
    const year = Number(String(first || release?.date || "").slice(0, 4));
    return {
      videos,
      song: {
        mbid: recording.id,
        title: clip(recording.title, 300),
        artists: (recording["artist-credit"] || []).slice(0, 20).map((credit) => ({ name: clip(credit.name, 200), mbid: credit.artist?.id })),
        ...(release ? { album: { title: clip(release.title, 300), mbid: release.id, ...(year >= 1800 && year <= 2200 ? { year } : {}) } } : {}),
        ...duration(Math.round(recording.length / 1000)),
        isVideo: Boolean(recording.video),
        source: "musicbrainz",
      },
    };
  }
  return null;
}

const searchesByUser = new Map();
async function fromYouTube(query, user) {
  if (!YOUTUBE_KEY) return null;
  const used = searchesByUser.get(String(user)) || 0;
  if (youtubeSearches <= 0 || used >= YOUTUBE_PER_USER) return undefined;
  youtubeSearches -= 1;
  searchesByUser.set(String(user), used + 1);
  const search = await getJson(`https://www.googleapis.com/youtube/v3/search?${new URLSearchParams({
    part: "snippet", type: "video", videoCategoryId: "10", videoEmbeddable: "true", maxResults: "5", q: query, key: YOUTUBE_KEY,
  })}`);
  if (!search) return undefined; // quota, key or network trouble is not an answer
  const best = (search.items || [])
    .map((item) => ({ id: item.id?.videoId, title: cleanTitle(item.snippet?.title || ""), artist: channelArtist(item.snippet?.channelTitle) }))
    .find((item) => VIDEO_ID.test(item.id || "") && wordMatch(query, `${item.title} ${item.artist}`) >= MATCH);
  if (!best) return null;
  const details = await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: "contentDetails", id: best.id, key: YOUTUBE_KEY })}`);
  return {
    videos: [best.id],
    song: {
      title: clip(best.title, 300), artists: best.artist ? [{ name: clip(best.artist, 200) }] : [],
      ...duration(isoSeconds(details?.items?.[0]?.contentDetails?.duration)), isVideo: true, popularity: 0, source: "youtube-api",
    },
  };
}

async function save(found) {
  // Open-data songs sort before youtube-api ones, so a youtube-api song matches only when it is the only one.
  const existing = await CatalogSong.findOne({ $or: [{ _id: { $in: found.videos } }, { alternates: { $in: found.videos } }] }, { source: 1, requested: 1 })
    .sort({ source: 1 }).lean();
  // A youtube-api song MusicBrainz now knows takes the open data, so the 30-day refresh leaves it alone.
  const converting = existing?.source === "youtube-api" && found.song.source === "musicbrainz";
  if (existing && !converting) {
    if (!existing.requested) await CatalogSong.updateOne({ _id: existing._id }, { $set: { requested: true } });
    return existing._id;
  }
  const id = existing?._id || found.videos[0];
  await CatalogSong.updateOne(
    { _id: id },
    {
      $set: {
        ...found.song,
        ...(found.song.mbid ? { popularity: await listeners(found.song.mbid) } : {}),
        alternates: found.videos.filter((video) => video !== id).slice(0, 10),
        fetchedAt: new Date(),
        requested: true,
      },
      ...(converting && !found.song.durationSec ? { $unset: { durationSec: 1 } } : {}), // no YouTube length left behind
      $setOnInsert: { broken: false },
    },
    { upsert: true, runValidators: true },
  );
  return id;
}

// Without a database name the driver would quietly use "test"; the website would never see the songs.
const dbName = process.env.DB_NAME || decodeURIComponent(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(process.env.MONGODB_URL)?.[1] || "");
if (!dbName) throw new Error("Set the CATALOG_DB_NAME variable (the website's database name) or put it in MONGODB_URL.");
await mongoose.connect(process.env.MONGODB_URL, { dbName });
const report = { refreshed: 0, removed: 0, deletedRequests: 0, added: 0, notFound: 0, waiting: 0, errors: 0, library: 0, similar: 0 };

// Deletes YouTube-API songs; their requests become not-found.
async function removeYoutubeSongs(filter) {
  const ids = (await CatalogSong.find({ ...filter, source: "youtube-api" }, { _id: 1 }).lean()).map((song) => song._id);
  if (!ids.length) return;
  report.removed += (await CatalogSong.deleteMany({ _id: { $in: ids }, source: "youtube-api" })).deletedCount;
  await SongRequest.updateMany({ songId: { $in: ids } }, { $set: { status: "not-found" }, $unset: { songId: 1 } });
}

// 1: refresh YouTube API data past 25 days; whatever is still past 29 days goes (YouTube allows 30).
const due = (await CatalogSong.find({ source: "youtube-api", fetchedAt: { $lt: refreshBefore() } }, { _id: 1 }).lean()).map((song) => song._id);
for (let i = 0; i < due.length; i += 50) {
  const ids = due.slice(i, i + 50);
  const data = YOUTUBE_KEY ? await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: "snippet,contentDetails,status", id: ids.join(","), key: YOUTUBE_KEY })}`) : null;
  if (YOUTUBE_KEY && !data) continue; // YouTube unreachable: again tomorrow, until the 29-day removal below
  const live = new Map((data?.items || []).filter((item) => item.status?.embeddable !== false).map((item) => [item.id, item]));
  for (const id of ids) {
    const item = live.get(id);
    if (!item) continue;
    await CatalogSong.updateOne({ _id: id }, { $set: { ...youtubeFields(item), fetchedAt: new Date() } });
    report.refreshed += 1;
  }
  // Without a key nothing can be refreshed, so these leave at 25 days.
  await removeYoutubeSongs({ _id: { $in: ids.filter((id) => !live.has(id)) } });
}
await removeYoutubeSongs({ fetchedAt: { $lt: daysAgo(29) } });
// Answered requests are kept 30 days (privacy page); songs they added stay, marked requested.
report.deletedRequests = (await SongRequest.deleteMany({ status: { $in: ["added", "not-found"] }, updatedAt: { $lt: daysAgo(30) } })).deletedCount;

// 2: open requests, oldest first, not tried in the last 7 days; one lookup per distinct song.
const answers = new Map();
const open = await SongRequest.find({ status: "open", $or: [{ triedAt: { $exists: false } }, { triedAt: { $lt: daysAgo(7) } }] })
  .sort({ createdAt: 1 }).limit(300).lean();
for (const request of open) {
  try {
    if (!answers.has(request.queryKey)) {
      let found = await fromMusicBrainz(request.query);
      if (found === null) found = await fromYouTube(request.query, request.user);
      answers.set(request.queryKey, found ? await save(found) : found);
    }
    const songId = answers.get(request.queryKey);
    const answer = songId ? { status: "added", songId } : songId === null ? { status: "not-found" } : {};
    await SongRequest.updateOne({ _id: request._id }, { $set: { ...answer, triedAt: new Date() } });
    report[songId ? "added" : songId === null ? "notFound" : "waiting"] += 1;
  } catch (error) {
    report.errors += 1; // one bad record must not stop the night; it is tried again tomorrow
    log(`request ${request._id} failed: ${error.message}`);
  }
  if (musicbrainzDown) break; // MusicBrainz unreachable: the rest wait for tomorrow
}

// 3: library songs the catalog lacks, oldest first. Already in the catalog: dropped from the queue.
// The rest need the YouTube API (1 unit per 50): music videos it embeds are added; non-music, blocked
// or gone ones leave the queue. If YouTube fails, the rest wait for tomorrow.
const libraryLimit = setting("CATALOG_LIBRARY_IMPORTS", 5000);
const misses = libraryLimit // limit(0) would mean all
  ? (await CatalogMiss.find({}, { _id: 1 }).sort({ firstSeenAt: 1 }).limit(libraryLimit).lean()).map((miss) => miss._id)
  : [];
const inCatalog = new Set((await CatalogSong.find({ $or: [{ _id: { $in: misses } }, { alternates: { $in: misses } }] }, { alternates: 1 }).lean())
  .flatMap((song) => [song._id, ...(song.alternates || [])]));
await CatalogMiss.deleteMany({ _id: { $in: misses.filter((id) => inCatalog.has(id)) } });
const queued = YOUTUBE_KEY ? misses.filter((id) => !inCatalog.has(id)) : [];
for (let i = 0; i < queued.length; i += 50) {
  const ids = queued.slice(i, i + 50);
  const data = await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: "snippet,contentDetails,status", id: ids.join(","), key: YOUTUBE_KEY })}`);
  if (!data) {
    log("YouTube videos.list failed: library imports wait for tomorrow");
    break;
  }
  for (const item of data.items || []) {
    if (item.status?.embeddable === false || item.snippet?.categoryId !== "10") continue; // Music only
    // Insert only: a song saved meanwhile keeps its data.
    report.library += (await CatalogSong.updateOne({ _id: item.id }, {
      $setOnInsert: { ...youtubeFields(item), isVideo: true, popularity: 0, source: "youtube-api", fetchedAt: new Date(), broken: false },
    }, { upsert: true, runValidators: true })).upsertedCount;
  }
  await CatalogMiss.deleteMany({ _id: { $in: ids } });
}

// 4: similar artists for radio, the most popular first: never filled, or filled over 30 days ago.
const similarLimit = setting("CATALOG_SIMILAR_ARTISTS", 1500);
const stale = similarLimit // limit(0) would mean all
  ? await CatalogArtist.find({ $or: [{ similarAt: { $exists: false } }, { similarAt: { $lt: daysAgo(30) } }] }, { _id: 1 })
    .sort({ popularity: -1 }).limit(similarLimit).lean()
  : [];
for (const artist of stale) {
  const rows = await paced("listenbrainz", `https://labs.api.listenbrainz.org/similar-artists/json?${new URLSearchParams({ artist_mbids: artist._id, algorithm: SIMILAR_ALGORITHM })}`, {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!Array.isArray(rows)) {
    log("ListenBrainz similar artists failed: the rest wait for tomorrow");
    break;
  }
  const ranked = rows.filter((row) => MBID.test(row?.artist_mbid || "") && row.artist_mbid !== artist._id)
    .sort((a, b) => (b.score || 0) - (a.score || 0)).map((row) => row.artist_mbid);
  // Only artists the catalog has, so radio and artist pages can use every one.
  const known = new Set(await CatalogArtist.distinct("_id", { _id: { $in: ranked } }));
  const similar = ranked.filter((id) => known.has(id)).slice(0, 50);
  await CatalogArtist.updateOne({ _id: artist._id }, { $set: { similar, similarAt: new Date() } });
  report.similar += 1;
}

log(JSON.stringify(report));
await mongoose.disconnect();
