// Phase 1 of the song catalog: how many MusicBrainz recordings (CC0 core data) link to a
// YouTube video, how many artists link to a YouTube channel, and how popular those songs are.
// Usage: node scripts/catalog/coverage.mjs <extracted mbdump dir>  (prints a Markdown report)
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dumpRow, youtubeChannel, youtubeVideoId } from "./youtubeLinks.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: coverage.mjs <mbdump dir>");
const VIDEO_ATTRIBUTE_GID = "112054d5-e706-4dd8-99ea-09aabee36cd6";
const POPULARITY_SAMPLE = 20_000;

async function* rows(table) {
  for await (const line of createInterface({ input: createReadStream(`${dir}/${table}`), crlfDelay: Infinity })) {
    if (line) yield dumpRow(line);
  }
}

// link_type: id parent child_order gid entity_type0 entity_type1 name ...
const recordingTypes = new Map();
const artistYoutubeTypes = new Set();
for await (const [id, , , , type0, type1, name] of rows("link_type")) {
  if (type0 === "recording" && type1 === "url" && (name === "free streaming" || name === "streaming")) recordingTypes.set(id, name);
  if (type0 === "artist" && type1 === "url" && /youtube/i.test(name)) artistYoutubeTypes.add(id);
}

// link_attribute_type: id parent root child_order gid name ...
let videoAttributeId = null;
for await (const [id, , , , gid] of rows("link_attribute_type")) if (gid === VIDEO_ATTRIBUTE_GID) videoAttributeId = id;

// link: id link_type ...
const linkType = new Map();
for await (const [id, type] of rows("link")) {
  if (recordingTypes.has(type) || artistYoutubeTypes.has(type)) linkType.set(id, type);
}

// link_attribute: link attribute_type created
const videoLinks = new Set();
for await (const [link, attribute] of rows("link_attribute")) {
  if (attribute === videoAttributeId && linkType.has(link)) videoLinks.add(link);
}

// url: id gid url ...
const urlVideo = new Map();
const channelUrls = new Set();
for await (const [id, , url] of rows("url")) {
  const videoId = youtubeVideoId(url);
  if (videoId) urlVideo.set(id, videoId);
  else if (youtubeChannel(url)) channelUrls.add(id);
}

// l_recording_url: id link entity0(recording) entity1(url) ...
const recordings = new Map(); // recording id -> { videos:Set, free, paid, videoAttr }
const videoIds = new Set();
for await (const [, link, recording, url] of rows("l_recording_url")) {
  const type = linkType.get(link);
  const videoId = urlVideo.get(url);
  if (!type || !recordingTypes.has(type) || !videoId) continue;
  const entry = recordings.get(recording) || { videos: new Set(), free: false, paid: false, videoAttr: false };
  entry.videos.add(videoId);
  if (recordingTypes.get(type) === "free streaming") entry.free = true; else entry.paid = true;
  if (videoLinks.has(link)) entry.videoAttr = true;
  recordings.set(recording, entry);
  videoIds.add(videoId);
}

// recording: id gid name artist_credit length comment edits_pending last_updated video
const gids = new Map();
const credits = new Set();
let videoRecordings = 0;
let withLength = 0;
for await (const [id, gid, , credit, length, , , , video] of rows("recording")) {
  if (!recordings.has(id)) continue;
  gids.set(id, gid);
  credits.add(credit);
  if (video === "t") videoRecordings += 1;
  if (length) withLength += 1;
}

// artist_credit_name: artist_credit position artist name join_phrase
const artists = new Set();
for await (const [credit, , artist] of rows("artist_credit_name")) if (credits.has(credit)) artists.add(artist);

// l_artist_url: id link entity0(artist) entity1(url) ...
const channelArtists = new Set();
let channelArtistsWithSongs = 0;
for await (const [, link, artist, url] of rows("l_artist_url")) {
  if (!artistYoutubeTypes.has(linkType.get(link)) || !channelUrls.has(url) || channelArtists.has(artist)) continue;
  channelArtists.add(artist);
  if (artists.has(artist)) channelArtistsWithSongs += 1;
}

// Popularity from ListenBrainz (CC0), on a random sample of the linked recordings.
async function popularity(mbids) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch("https://api.listenbrainz.org/1/popularity/recording", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "HeyKasa-catalog-coverage/1.0 (https://github.com/6NCLegend9/Spotify-clone)" },
      body: JSON.stringify({ recording_mbids: mbids }),
    });
    if (response.status === 429 || response.status >= 500) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
      continue;
    }
    if (!response.ok) throw new Error(`ListenBrainz popularity ${response.status}`);
    return response.json();
  }
  throw new Error("ListenBrainz popularity kept failing");
}
const allGids = [...gids.values()];
for (let i = allGids.length - 1; i > 0; i -= 1) {
  const j = Math.floor(Math.random() * (i + 1));
  [allGids[i], allGids[j]] = [allGids[j], allGids[i]];
}
const sample = allGids.slice(0, POPULARITY_SAMPLE);
const listeners = [];
let popularityError = "";
try {
  for (let i = 0; i < sample.length; i += 100) {
    for (const item of await popularity(sample.slice(i, i + 100))) listeners.push(Number(item?.total_user_count) || 0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
} catch (error) {
  popularityError = error.message;
}
const share = (min) => (listeners.length ? listeners.filter((count) => count >= min).length / listeners.length : 0);
const estimate = (min) => Math.round(share(min) * recordings.size);

const count = (predicate) => [...recordings.values()].filter(predicate).length;
const report = {
  dump: process.env.MB_DUMP || "",
  recordingsWithYoutube: recordings.size,
  distinctYoutubeVideos: videoIds.size,
  freeStreaming: count((entry) => entry.free),
  paidStreamingOnly: count((entry) => entry.paid && !entry.free),
  taggedVideo: count((entry) => entry.videoAttr),
  musicVideoRecordings: videoRecordings,
  withLength,
  artistsWithSongs: artists.size,
  artistsWithYoutubeChannel: channelArtists.size,
  artistsWithSongsAndChannel: channelArtistsWithSongs,
  popularitySample: listeners.length,
  popularityError,
  estimated: { atLeast1Listener: estimate(1), atLeast10: estimate(10), atLeast100: estimate(100), atLeast1000: estimate(1000) },
};
writeFileSync("catalog-coverage.json", `${JSON.stringify(report, null, 2)}\n`);
const n = (value) => value.toLocaleString("en-US");
console.log(`## Song catalog coverage (MusicBrainz ${report.dump || "dump"})

| What | Count |
|---|---|
| Recordings with a YouTube video link | **${n(report.recordingsWithYoutube)}** |
| Distinct YouTube videos | ${n(report.distinctYoutubeVideos)} |
| Via "free streaming" link | ${n(report.freeStreaming)} |
| Only via "streaming" link | ${n(report.paidStreamingOnly)} |
| Link tagged "video" | ${n(report.taggedVideo)} |
| Recording itself is a music video | ${n(report.musicVideoRecordings)} |
| Has a length | ${n(report.withLength)} |
| Artists with at least one linked song | ${n(report.artistsWithSongs)} |
| Artists with a YouTube channel link | ${n(report.artistsWithYoutubeChannel)} (${n(report.artistsWithSongsAndChannel)} of them have linked songs) |

**Popularity (ListenBrainz, random sample of ${n(report.popularitySample)} linked recordings, scaled to all):**
${report.popularityError ? `sample stopped early: ${report.popularityError}\n` : ""}
| Listeners on ListenBrainz | Estimated songs |
|---|---|
| 1 or more | ${n(report.estimated.atLeast1Listener)} |
| 10 or more | ${n(report.estimated.atLeast10)} |
| 100 or more | ${n(report.estimated.atLeast100)} |
| 1,000 or more | ${n(report.estimated.atLeast1000)} |
`);
