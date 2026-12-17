import { cleanTitle } from "./text.js";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function runsText(value) {
  if (!value) return "";
  if (typeof value.simpleText === "string") return cleanTitle(value.simpleText);
  return cleanTitle((Array.isArray(value.runs) ? value.runs : []).map((run) => run?.text || "").join(""));
}

function seconds(text) {
  return /^\d+(?::[0-5]\d){1,2}$/.test(text)
    ? text.split(":").reduce((total, part) => total * 60 + Number(part), 0)
    : 0;
}

// Reads the playlist panel of a /next response for playlist "RD<videoId>".
export function normalizeYoutubeMix(seedId, data) {
  const contents = data?.contents?.twoColumnWatchNextResults?.playlist?.playlist?.contents;
  const seen = new Set([seedId]);
  const tracks = [];
  for (const entry of Array.isArray(contents) ? contents : []) {
    const video = entry?.playlistPanelVideoRenderer;
    const id = video?.videoId;
    const title = runsText(video?.title);
    if (!VIDEO_ID.test(id || "") || !title || seen.has(id)) continue;
    seen.add(id);
    const channel = runsText(video.shortBylineText || video.longBylineText).replace(/\s+-\s+Topic$/i, "");
    const thumbs = video.thumbnail?.thumbnails;
    const thumbnail = Array.isArray(thumbs) && thumbs.length ? String(thumbs[thumbs.length - 1]?.url || "") : "";
    tracks.push({
      id,
      type: "video",
      title,
      channel,
      thumbnail: /^https:\/\/i\.ytimg\.com\//.test(thumbnail) ? thumbnail : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      duration: seconds(runsText(video.lengthText)),
    });
  }
  return tracks;
}
