// Nightly: answers "Request this song" and keeps songs found through the YouTube API within
// YouTube's 30-day limit (policy III.E.4). Needs MONGODB_URL; YOUTUBE_API_KEY is optional.
//   1. MusicBrainz search (CC0, 1 request a second): a recording with a YouTube link.
//   2. Otherwise the official YouTube search (its search.list pool is 100 calls a day).
//   3. YouTube-API songs older than 25 days are refreshed with videos.list, or removed.
import mongoose from "mongoose";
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
let youtubeSearches = Number(process.env.CATALOG_YOUTUBE_SEARCHES) || 80;
const MATCH = 0.8; // share of the request's words the found song must contain
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (value, max) => String(value || "").trim().slice(0, max);
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function getJson(url, init = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (response?.ok) return response.json();
    if (response && ![429, 500, 502, 503, 504].includes(response.status)) {
      if (response.status === 403 && url.includes("googleapis")) youtubeSearches = 0; // quota spent
      return null;
    }
    await sleep(2000 * (attempt + 1));
  }
  return null;
}

let lastMusicBrainz = 0;
async function musicbrainz(path) {
  await sleep(Math.max(0, lastMusicBrainz + 1100 - Date.now()));
  lastMusicBrainz = Date.now();
  return getJson(`https://musicbrainz.org/ws/2/${path}`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
}

async function listeners(mbid) {
  const data = await getJson("https://api.listenbrainz.org/1/popularity/recording", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ recording_mbids: [mbid] }),
  });
  return Number(data?.[0]?.total_user_count) || 0;
}

async function fromMusicBrainz(query) {
  const terms = words(query).join(" ");
  if (!terms) return null;
  const found = await musicbrainz(`recording?fmt=json&limit=25&query=${encodeURIComponent(`recording:(${terms}) OR artist:(${terms})`)}`);
  const candidates = (found?.recordings || [])
    .map((recording) => ({ recording, match: wordMatch(query, `${recording.title} ${(recording["artist-credit"] || []).map((credit) => credit.name).join(" ")}`) }))
    .filter((candidate) => candidate.match >= MATCH)
    .sort((a, b) => b.match - a.match || (b.recording.score || 0) - (a.recording.score || 0))
    .slice(0, 3);
  for (const { recording: hit } of candidates) {
    const recording = await musicbrainz(`recording/${hit.id}?fmt=json&inc=url-rels+artist-credits+releases`);
    const videos = recordingVideos(recording?.relations, youtubeVideoId);
    if (!videos.length) continue;
    const release = (recording.releases || []).find((item) => item.status === "Official") || recording.releases?.[0];
    const year = Number(String(recording["first-release-date"] || release?.date || "").slice(0, 4));
    return {
      videos,
      song: {
        mbid: recording.id,
        title: clip(recording.title, 300),
        artists: (recording["artist-credit"] || []).slice(0, 20).map((credit) => ({ name: clip(credit.name, 200), mbid: credit.artist?.id })),
        ...(release ? { album: { title: clip(release.title, 300), mbid: release.id, ...(year >= 1800 && year <= 2200 ? { year } : {}) } } : {}),
        ...(recording.length >= 1000 ? { durationSec: Math.round(recording.length / 1000) } : {}),
        isVideo: Boolean(recording.video),
        popularity: await listeners(recording.id),
        source: "musicbrainz",
      },
    };
  }
  return null;
}

async function fromYouTube(query) {
  if (!YOUTUBE_KEY || youtubeSearches <= 0) return undefined; // undefined: try again another night
  youtubeSearches -= 1;
  const search = await getJson(`https://www.googleapis.com/youtube/v3/search?${new URLSearchParams({
    part: "snippet", type: "video", videoCategoryId: "10", videoEmbeddable: "true", maxResults: "5", q: query, key: YOUTUBE_KEY,
  })}`);
  const best = (search?.items || [])
    .map((item) => ({ id: item.id?.videoId, title: cleanTitle(item.snippet?.title || ""), artist: cleanArtist(item.snippet?.channelTitle || "").replace(/\s*-\s*topic$/i, "") }))
    .find((item) => VIDEO_ID.test(item.id || "") && wordMatch(query, `${item.title} ${item.artist}`) >= MATCH);
  if (!best) return null;
  const details = await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: "contentDetails", id: best.id, key: YOUTUBE_KEY })}`);
  const seconds = isoSeconds(details?.items?.[0]?.contentDetails?.duration);
  return {
    videos: [best.id],
    song: { title: clip(best.title, 300), artists: best.artist ? [{ name: clip(best.artist, 200) }] : [], ...(seconds ? { durationSec: seconds } : {}), isVideo: true, popularity: 0, source: "youtube-api" },
  };
}

async function save(found) {
  const existing = await CatalogSong.findOne({ $or: [{ _id: { $in: found.videos } }, { alternates: { $in: found.videos } }] }, { _id: 1 }).lean();
  if (existing) return existing._id;
  const now = new Date();
  await CatalogSong.updateOne(
    { _id: found.videos[0] },
    { $set: { ...found.song, alternates: found.videos.slice(1, 11), fetchedAt: now }, $setOnInsert: { broken: false } },
    { upsert: true, runValidators: true },
  );
  return found.videos[0];
}

await mongoose.connect(process.env.MONGODB_URL, { dbName: process.env.DB_NAME || undefined });
const report = { added: 0, notFound: 0, waiting: 0, refreshed: 0, removed: 0 };

// 1 and 2: open requests, oldest first; one lookup per distinct song.
const answers = new Map();
for (const request of await SongRequest.find({ status: "open" }).sort({ createdAt: 1 }).limit(300).lean()) {
  if (!answers.has(request.queryKey)) {
    let found = await fromMusicBrainz(request.query);
    if (!found) found = await fromYouTube(request.query);
    answers.set(request.queryKey, found === undefined ? undefined : found ? await save(found) : null);
  }
  const songId = answers.get(request.queryKey);
  if (songId === undefined) report.waiting += 1;
  else {
    await SongRequest.updateOne({ _id: request._id }, songId ? { $set: { status: "added", songId } } : { $set: { status: "not-found" } });
    report[songId ? "added" : "notFound"] += 1;
  }
}

// 3: YouTube API data is kept at most 30 days: refresh it, or remove what YouTube no longer returns.
const due = (await CatalogSong.find({ source: "youtube-api", fetchedAt: { $lt: refreshBefore() } }, { _id: 1 }).lean()).map((song) => song._id);
for (let i = 0; i < due.length; i += 50) {
  const ids = due.slice(i, i + 50);
  const data = YOUTUBE_KEY ? await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: "snippet,contentDetails,status", id: ids.join(","), key: YOUTUBE_KEY })}`) : null;
  if (YOUTUBE_KEY && !data) continue; // YouTube unreachable: next night (still inside 30 days)
  const live = new Map((data?.items || []).filter((item) => item.status?.embeddable !== false).map((item) => [item.id, item]));
  for (const id of ids) {
    const item = live.get(id);
    if (!item) continue;
    const seconds = isoSeconds(item.contentDetails?.duration);
    await CatalogSong.updateOne({ _id: id }, { $set: {
      title: clip(cleanTitle(item.snippet?.title || ""), 300) || "Untitled",
      artists: [{ name: clip(cleanArtist(item.snippet?.channelTitle || "").replace(/\s*-\s*topic$/i, ""), 200) || "Unknown artist" }],
      ...(seconds ? { durationSec: seconds } : {}),
      fetchedAt: new Date(),
    } });
    report.refreshed += 1;
  }
  const gone = ids.filter((id) => !live.has(id));
  // Without a key nothing can be refreshed, so these leave before the 30 days are up.
  if (gone.length) {
    report.removed += (await CatalogSong.deleteMany({ _id: { $in: gone }, source: "youtube-api" })).deletedCount;
    await SongRequest.updateMany({ songId: { $in: gone } }, { $set: { status: "not-found" }, $unset: { songId: 1 } });
  }
}

log(JSON.stringify(report));
await mongoose.disconnect();
