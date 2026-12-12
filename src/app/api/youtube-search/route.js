import { randomUUID } from "node:crypto";
import { withProviderRequest } from "@/utils/providerRequestContext.mjs";
import { logServerDiagnostic } from "@/utils/diagnostics.mjs";
import { NextResponse } from "next/server";
import { hasYouTubeApiKey, youtubeFetch, searchYouTubeChannels, parseIsoDuration } from "@/utils/youtubeApi";
import { cleanTitle } from "@/utils/text";
import { getClientKey, isRateLimited } from "@/utils/rateLimit";
import { normalizeYoutubeSearchPurpose, youtubeSearchLimitFor } from "@/utils/youtubeSearchPurpose.mjs";
import { readSearchOptions } from "@/utils/searchOptions.mjs";
import { buildOfficialMusicQuery, filterDiscoveryMusicResults, rankOfficialMusicResults } from "@/utils/officialMusicSearch.mjs";
import { diversifyRadioTracks } from "@/utils/radioSeed.mjs";
import { catalogEnabled, radio, searchArtists, searchCatalog, searchLists } from "@/utils/catalog.mjs";
import { RADIO_QUERY_SUFFIX, catalogSearchResults, stripRadioSuffix } from "@/utils/catalogShape.mjs";
import {
  apiError,
  handleApiError,
} from "@/utils/apiResponse";

export const runtime = "nodejs";
export const maxDuration = 20;

function upstreamCode(status) {
  if (status === 429) return "RATE_LIMITED";
  if (status === 503) return "SERVICE_UNAVAILABLE";
  return "BAD_GATEWAY";
}

function isRadioDiscoveryQuery(query, type, order) {
  return type === "video"
    && order === "relevance"
    && RADIO_QUERY_SUFFIX.test(String(query || ""));
}

export async function GET(request) {
  const requestId = randomUUID();
  const started = performance.now();
  return withProviderRequest(requestId, async () => {
    const response = await searchResponse(request);
    response.headers.set("X-Request-Id", requestId);
    logServerDiagnostic("request", { requestId, route: "/api/youtube-search", status: response.status, durationMs: performance.now() - started });
    return response;
  });
}

async function searchResponse(request) {
  try {
    const url = new URL(request.url);
    const { query, type, order, duration, pageToken, requireOfficial } = readSearchOptions(url.searchParams);
    const radioDiscovery = isRadioDiscoveryQuery(query, type, order);
    const seedArtist = String(url.searchParams.get("seedArtist") || "")
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100);
    const radioMix = { seedArtist, limit: 20, maxPerArtist: 1, maxSeedArtist: seedArtist ? 0 : 1, artistGap: 3 };

    const purpose = normalizeYoutubeSearchPurpose(url.searchParams.get("purpose"));
    const purposeLimit = await isRateLimited(
      getClientKey(request, `youtube-search:${purpose}`),
      { ...youtubeSearchLimitFor(purpose), storage: "memory" },
    );
    if (purposeLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: purposeLimit.retryAfter,
        message: "Too many search requests for this activity. Please slow down.",
      });
    }

    // Keep one persistent route-wide ceiling across server instances. The
    // purpose buckets above protect user-facing fairness without adding a
    // second MongoDB write to every search request.
    const globalLimit = await isRateLimited(
      getClientKey(request, "youtube-search:global"),
      { windowMs: 60_000, max: 180 },
    );
    if (globalLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: globalLimit.retryAfter,
        message: "Too many search requests. Please slow down.",
      });
    }

    if (catalogEnabled()) {
      // The catalog answers in one page of up to limit songs (1-50, default 20), so pageToken is not used.
      const asked = Number(url.searchParams.get("limit"));
      const limit = Number.isInteger(asked) && asked >= 1 && asked <= 50 ? asked : 20;
      // Queue radio ("<artist> <song> similar songs") plays the radio of the best match, not title lookalikes.
      const radioFor = async (text) => {
        const [best] = (await searchCatalog(text, { limit: 1 })).tracks;
        return best ? radio(best.id) : [];
      };
      const items = type === "channel" ? await searchArtists(query)
        : type === "playlist" ? await searchLists(query)
          : radioDiscovery ? await radioFor(stripRadioSuffix(query))
            : (await searchCatalog(query, { limit, duration, order })).tracks;
      const results = catalogSearchResults(items, type, query);
      return NextResponse.json(
        { results: radioDiscovery ? diversifyRadioTracks(results, radioMix) : results, source: "catalog", nextPageToken: "" },
        { headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" } },
      );
    }

    if (!hasYouTubeApiKey()) {
      return apiError("SERVICE_UNAVAILABLE", {
        message: "YouTube search is not configured.",
      });
    }

    const params = {
      part: "snippet",
      type,
      maxResults: type === "video" ? "20" : "12",
      q: type === "video" ? buildOfficialMusicQuery(query) : query,
      order,
      ...(pageToken ? { pageToken } : {}),
    };
    if (type === "video") {
      // Keep the result set inside YouTube's Music category and reject sources
      // that cannot be played inside the app's embedded player.
      params.videoCategoryId = "10";
      params.videoEmbeddable = "true";
      params.videoSyndicated = "true";
      params.videoDuration = duration;
      params.safeSearch = "moderate";
    }

    const { ok, status, data, source } = type === "channel" && !requireOfficial
      ? await searchYouTubeChannels(query)
      : await youtubeFetch("search", params, { next: { revalidate: 3600 }, requireOfficial });

    if (!ok) {
      return apiError(upstreamCode(status), {
        message: requireOfficial ? "These search filters or this page are temporarily unavailable. Try relevance without filters." : "YouTube search failed.",
      });
    }

    const results = (Array.isArray(data?.items) ? data.items : [])
      .filter((item) => type !== "video" || item?.status?.embeddable !== false)
      .filter((item) => item?.id?.videoId || item?.id?.channelId || item?.id?.playlistId)
      .map((item) => ({
        id: item.id.videoId || item.id.channelId || item.id.playlistId,
        type,
        title: cleanTitle(item.snippet?.title || ""),
        channel: cleanTitle(item.snippet?.channelTitle || ""),
        channelId: item.snippet?.channelId || item.id?.channelId || "",
        description: cleanTitle(item.snippet?.description || ""),
        publishedAt: item.snippet?.publishedAt || "",
        thumbnail:
          item.snippet?.thumbnails?.high?.url
          || item.snippet?.thumbnails?.medium?.url
          || item.snippet?.thumbnails?.default?.url
          || "",
        ...(type === "video" ? { duration: parseIsoDuration(item.contentDetails?.duration) } : {}),
        seedQuery: query,
        genre: query,
      }));

    const playbackResults = type === "video" ? filterDiscoveryMusicResults(results, query) : results;
    const rankedResults = type === "video" && order === "relevance"
      ? rankOfficialMusicResults(playbackResults, query)
      : playbackResults;
    const responseResults = radioDiscovery
      ? diversifyRadioTracks(rankedResults, radioMix)
      : rankedResults;

    return NextResponse.json(
      { results: responseResults, source: source || "fallback", nextPageToken: typeof data?.nextPageToken === "string" ? data.nextPageToken : "" },
      {
        headers: {
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, "YouTube search");
  }
}
