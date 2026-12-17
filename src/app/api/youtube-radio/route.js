import { NextResponse } from "next/server";
import { fetchYouTubeMix, youtubeFetch } from "@/utils/youtubeApi";
import { filterDiscoveryMusicResults, rankOfficialMusicResults, sanitizeMusicSearchQuery } from "@/utils/officialMusicSearch.mjs";
import { getClientKey, isRateLimited, rateLimitUserId } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { cleanTitle } from "@/utils/text";
import { catalogEnabled, getSongs, radio, searchCatalog } from "@/utils/catalog.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const TOPIC_CHANNEL = /\s-\s*topic$/i;

// Mixes seeded from an auto-generated "- Topic" audio upload are mostly
// filler, so first look for the song's music video and seed from that.
async function musicVideoSeed(query) {
  const q = sanitizeMusicSearchQuery(query);
  if (!q) return "";
  const { ok, data } = await youtubeFetch("search", {
    part: "snippet", type: "video", maxResults: "10", q, videoCategoryId: "10", videoEmbeddable: "true",
  }, { next: { revalidate: 3600 } }).catch(() => ({ ok: false }));
  if (!ok) return "";
  const results = (Array.isArray(data?.items) ? data.items : [])
    .filter((item) => VIDEO_ID.test(item?.id?.videoId || ""))
    .map((item) => ({
      id: item.id.videoId,
      title: cleanTitle(item.snippet?.title || ""),
      channel: cleanTitle(item.snippet?.channelTitle || ""),
    }));
  return rankOfficialMusicResults(results, q).find((item) => !TOPIC_CHANNEL.test(item.channel))?.id || "";
}

// Similar songs for autoplay, from YouTube's Mix for the seed track.
export async function GET(request) {
  try {
    const userId = await rateLimitUserId(request);
    const limit = await isRateLimited(getClientKey(request, "youtube-radio", userId), { windowMs: 60_000, max: 30 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    if (!VIDEO_ID.test(id)) {
      return apiError("VALIDATION_ERROR", { message: "A valid video id is required." });
    }
    if (catalogEnabled()) {
      // A song not imported yet borrows the radio of its best catalog match for q (artist + title).
      const [known] = await getSongs([id]);
      const seed = known ? id : (await searchCatalog(request.nextUrl.searchParams.get("q") || "", { limit: 1 })).tracks[0]?.id || "";
      return NextResponse.json({ results: seed ? await radio(seed) : [], source: "catalog", seed: seed || id }, {
        headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
      });
    }
    const videoSeed = await musicVideoSeed(request.nextUrl.searchParams.get("q") || "");
    const seeds = [...new Set([videoSeed, id].filter(Boolean))];
    // The track's own Mix is only a fallback: when seeded from an audio upload
    // it is mostly filler, so skip it once the music-video Mix is usable.
    const mixes = [];
    for (const seed of seeds) {
      mixes.push(await fetchYouTubeMix(seed).catch(() => []));
      if (mixes.flat().length >= 10) break;
    }
    const seen = new Set(seeds);
    const merged = [];
    for (const track of mixes.flat()) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      merged.push(track);
    }
    return NextResponse.json({ results: filterDiscoveryMusicResults(merged), source: "youtube-mix", seed: seeds[0] }, {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return handleApiError(error, "YouTube radio");
  }
}
