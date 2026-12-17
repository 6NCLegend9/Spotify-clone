// Parsers for YouTube links found in open music data (MusicBrainz, Wikidata).
// Shared by the coverage count and the nightly catalog import.

const VIDEO_URL = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/i;
const CHANNEL_URL = /^https?:\/\/(?:www\.|m\.|music\.)?youtube\.com\/(?:channel\/(UC[A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])|@[^/?#\s]+|c\/[^/?#\s]+|user\/[^/?#\s]+)/i;

/** The 11-character video ID of a YouTube video link, or "" for anything else. */
export function youtubeVideoId(url) {
  return String(url || "").match(VIDEO_URL)?.[1] || "";
}

/** { channelId } for a YouTube channel link ("" when the link is an @handle/c/user page), or null. */
export function youtubeChannel(url) {
  const match = String(url || "").match(CHANNEL_URL);
  return match ? { channelId: match[1] || "" } : null;
}

/** One row of a MusicBrainz PostgreSQL dump file (COPY text format): tab-separated, \N for null. */
export function dumpRow(line) {
  return line.split("\t").map((value) => (value === "\\N" ? null : value.replace(/\\(.)/g, (_, c) => ({ t: "\t", n: "\n", r: "\r", "\\": "\\" })[c] ?? c)));
}
