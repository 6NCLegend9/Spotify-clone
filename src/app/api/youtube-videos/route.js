import { NextResponse } from "next/server";
import { hasYouTubeApiKey, youtubeFetch, parseIsoDuration } from "@/utils/youtubeApi";
import { cleanTitle } from "@/utils/text";
import { getClientKey, isRateLimited, rateLimitUserId } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { catalogEnabled, getSongs, oembedTracks } from "@/utils/catalog.mjs";
import CatalogMiss from "@/models/CatalogMiss";

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export const runtime = "nodejs";
export const maxDuration = 20;

function upstreamCode(status) {
  if (status === 429) return "RATE_LIMITED";
  if (status === 503) return "SERVICE_UNAVAILABLE";
  return "BAD_GATEWAY";
}

export async function GET(request) {
  try {
    const userId = await rateLimitUserId(request);
    const rateLimit = await isRateLimited(getClientKey(request, "", userId), { windowMs: 60_000, max: 40 });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "Too many requests. Please slow down and try again shortly.",
      });
    }

    if (!catalogEnabled() && !hasYouTubeApiKey()) {
      return apiError("SERVICE_UNAVAILABLE", {
        message: "YouTube video details are not configured.",
      });
    }

    const idParameters = request.nextUrl.searchParams.getAll("id");
    if (idParameters.reduce((length, value) => length + value.length, 0) > 1_000) {
      return apiError("VALIDATION_ERROR", { message: "Too many video identifiers were provided." });
    }
    const requestedIds = idParameters.flatMap((value) => value.split(","));
    const ids = [...new Set(requestedIds.filter((id) => YOUTUBE_ID_PATTERN.test(id)))].slice(0, 50);

    if (ids.length === 0) {
      return NextResponse.json({ tracks: [] });
    }

    let tracks;
    let pendingIds = [];
    if (catalogEnabled()) {
      tracks = await getSongs(ids);
      const found = new Set(tracks.map((track) => track.id));
      const missingIds = ids.filter((id) => !found.has(id));
      // oEmbed fan-out is bucketed: guests (shared songs, public playlists, Week on Kasa) by address,
      // signed-in accounts by account with a roomier bucket (up to 50 lookups per request).
      const useOembed = missingIds.length > 0 && !(await isRateLimited(getClientKey(request, "oembed", userId),
        { windowMs: 60_000, max: userId ? 20 : 6 })).limited;
      // Skipped, not gone: the client can ask again for these later.
      if (!useOembed) pendingIds = missingIds;
      const missing = useOembed ? await oembedTracks(missingIds) : [];
      tracks.push(...missing);
      // Signed-in libraries queue them for the nightly import (video IDs only). Showing the library never fails because of it.
      if (userId && missing.length) {
        const now = new Date();
        try {
          await CatalogMiss.bulkWrite(missing.slice(0, 50).map(({ id }) => ({
            updateOne: { filter: { _id: id }, update: { $setOnInsert: { firstSeenAt: now }, $set: { lastSeenAt: now } }, upsert: true },
          })), { ordered: false });
        } catch {}
      }
    } else {
      const params = {
        part: "snippet,contentDetails",
        id: ids.join(","),
      };

      const { ok, status, data } = await youtubeFetch("videos", params, { next: { revalidate: 3600 } });

      if (!ok) {
        return apiError(upstreamCode(status), {
          message: "YouTube video details could not be loaded.",
        });
      }

      tracks = (Array.isArray(data?.items) ? data.items : [])
        .filter((item) => typeof item?.id === "string" && item.snippet)
        .map((item) => ({
          id: item.id,
          title: cleanTitle(item.snippet.title || ""),
          channel: cleanTitle(item.snippet.channelTitle || ""),
          channelId: item.snippet.channelId || "",
          description: cleanTitle(item.snippet.description || ""),
          publishedAt: item.snippet.publishedAt || "",
          thumbnail:
            item.snippet.thumbnails?.high?.url ||
            item.snippet.thumbnails?.medium?.url ||
            item.snippet.thumbnails?.default?.url ||
            "",
          duration: parseIsoDuration(item.contentDetails?.duration),
        }));
    }

    const order = new Map(ids.map((id, index) => [id, index]));
    tracks.sort((left, right) => order.get(left.id) - order.get(right.id));

    return NextResponse.json(
      pendingIds.length ? { tracks, pendingIds } : { tracks },
      {
        headers: {
          // An answer without the oEmbed songs (guest over its bucket) must not be cached for anyone else.
          "Cache-Control": !pendingIds.length && tracks.every((track) => track.duration > 0)
            ? "public, s-maxage=3600, stale-while-revalidate=86400"
            : "private, no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, "YouTube video details");
  }
}
