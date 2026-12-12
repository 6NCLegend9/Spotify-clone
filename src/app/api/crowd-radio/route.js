import { NextResponse } from "next/server";
import { youtubeFetch } from "@/utils/youtubeApi";
import { cleanTitle } from "@/utils/text";
import { buildOfficialMusicQuery, rankOfficialMusicResults } from "@/utils/officialMusicSearch.mjs";
import { isJamCode, normalizeJamCode } from "@/utils/jam.mjs";
import { isRateLimited } from "@/utils/rateLimit";
import {
  ApiRouteError,
  apiError,
  handleApiError,
  readRequestJson,
} from "@/utils/apiResponse";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { verifyCrowdProfiles } from "@/utils/crowdProfiles.mjs";
import { jamPublicKey } from "@/utils/jamSigning";
import { blendProfiles } from "@/utils/radioEngine.mjs";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import JamRoom from "@/models/JamRoom";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { crowdSeedTracks } from "@/utils/catalogLists.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 30;
// A YouTube search costs 100 quota units, so the room shares one pool per seed set.
const MAX_SEEDS_PER_REQUEST = 4;
const MAX_OWNERS_PER_SEED = 50;
const RESULTS_PER_SEED = 8;

const poolCache = new Map();

function cacheKey(roomId, seeds, owners) {
  // Cached tracks include listener attribution and preserve seed priority.
  // A room code may be reused, and matching search terms do not imply that
  // the listener IDs, display names or their order are still the same.
  return JSON.stringify([String(roomId), seeds, owners]);
}

function readCache(key) {
  const entry = poolCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    poolCache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key, value) {
  if (poolCache.size >= MAX_CACHE_ENTRIES) {
    poolCache.delete(poolCache.keys().next().value);
  }
  poolCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

function validatedSeeds(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ApiRouteError("VALIDATION_ERROR", { message: "seeds must be a non-empty array." });
  }
  return value.slice(0, MAX_SEEDS_PER_REQUEST).map((seed) => {
    const term = typeof seed?.term === "string" ? seed.term.trim().replace(/\s+/g, " ") : "";
    const kind = seed?.kind === "artist" || seed?.kind === "genre" ? seed.kind : null;
    if (term.length < 2 || term.length > 60 || !kind) {
      throw new ApiRouteError("VALIDATION_ERROR", {
        message: "Each seed needs a term of 2-60 characters and a kind of artist or genre.",
      });
    }
    const owners = (Array.isArray(seed?.owners) ? seed.owners : [])
      .filter((owner) => typeof owner === "string" && owner.trim())
      .slice(0, MAX_OWNERS_PER_SEED)
      .map((owner) => owner.trim().slice(0, 64));
    const ownerNames = (Array.isArray(seed?.ownerNames) ? seed.ownerNames : [])
      .filter((name) => typeof name === "string" && name.trim())
      .slice(0, MAX_OWNERS_PER_SEED)
      .map((name) => name.trim().slice(0, 60));
    if (owners.length === 0) {
      throw new ApiRouteError("VALIDATION_ERROR", { message: "Each seed needs at least one owner." });
    }
    return { term, kind, owners, ownerNames };
  });
}

/** Human-readable attribution shown on every track in the room. */
function seedReason({ term, ownerNames }) {
  const [first, second] = ownerNames;
  if (!first) return `Because the room likes ${term}`;
  if (ownerNames.length === 1) return `Because ${first} listens to ${term}`;
  if (ownerNames.length === 2) return `${first} and ${second} both like ${term}`;
  return `${first}, ${second} and ${ownerNames.length - 2} others like ${term}`;
}

function attribution(seed) {
  return {
    seedQuery: seed.term,
    genre: seed.kind === "genre" ? seed.term : "",
    owner: seed.owners[0],
    owners: seed.owners,
    ownerNames: seed.ownerNames,
    reason: seedReason(seed),
  };
}

function normalizeVideo(item, seed) {
  return {
    id: item?.id?.videoId,
    title: cleanTitle(item?.snippet?.title || ""),
    channel: cleanTitle(item?.snippet?.channelTitle || ""),
    thumbnail:
      item?.snippet?.thumbnails?.high?.url
      || item?.snippet?.thumbnails?.medium?.url
      || item?.snippet?.thumbnails?.default?.url
      || "",
    ...attribution(seed),
  };
}

// Catalog mode: the seed artist and similar artists, or the seed genre, from our own database.
async function catalogSeed(seed) {
  return (await crowdSeedTracks(seed, RESULTS_PER_SEED)).map((track) => ({ ...track, ...attribution(seed) }));
}

async function searchSeed(seed) {
  const suffix = seed.kind === "artist" ? "songs" : "music";
  const { ok, status, data } = await youtubeFetch(
    "search",
    {
      part: "snippet",
      type: "video",
      videoCategoryId: "10",
      videoEmbeddable: "true",
      videoSyndicated: "true",
      maxResults: String(RESULTS_PER_SEED),
      q: buildOfficialMusicQuery(`${seed.term} ${suffix}`),
    },
    { next: { revalidate: 3600 } },
  );
  if (!ok) {
    const error = new Error(`Seed search failed (${status})`);
    error.status = status;
    throw error;
  }
  const tracks = (Array.isArray(data?.items) ? data.items : [])
    .filter((item) => item?.id?.videoId)
    .map((item) => normalizeVideo(item, seed));
  return rankOfficialMusicResults(tracks, seed.term);
}

export async function POST(request) {
  try {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    const { user, email } = await getAuthenticatedAccount(request);
    const rateLimit = await isRateLimited(`crowd-radio:${email}`, {
      windowMs: 5 * 60_000,
      max: 8,
    });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "HeyKasa Crowd is refreshing too often. Please wait a moment.",
      });
    }

    const body = await readRequestJson(request);
    const code = normalizeJamCode(body?.code);
    if (!isJamCode(code)) {
      throw new ApiRouteError("VALIDATION_ERROR", { message: "A valid room code is required." });
    }
    if (!Array.isArray(body?.profiles) || body.profiles.length > 100) return apiError("VALIDATION_ERROR");
    const room = await JamRoom.findOne({
      code,
      closed: false,
      expiresAt: { $gt: new Date() },
      members: String(user._id),
    }).select("_id members").lean();
    if (!room) {
      throw new ApiRouteError("NOT_FOUND", { message: "This Jam is no longer available." });
    }

    const profiles = await verifyCrowdProfiles(body.profiles, jamPublicKey(), String(room._id), { memberIds: room.members });
    const blended = blendProfiles(profiles, { maxSeeds: MAX_SEEDS_PER_REQUEST });
    const seeds = validatedSeeds(blended.seeds);
    const key = cacheKey(room._id, seeds, blended.owners);
    const cached = readCache(key);
    if (cached) {
      return NextResponse.json({ ...cached, cached: true }, { headers: { "Cache-Control": "private, no-store" } });
    }

    // One failing seed (quota, network) must not empty the room's station.
    const settled = await Promise.allSettled(seeds.map((seed) => (catalogEnabled() ? catalogSeed(seed) : searchSeed(seed))));
    const tracks = settled.flatMap((entry) => (entry.status === "fulfilled" ? entry.value : []));
    if (tracks.length === 0) {
      const rateLimited = settled.some((entry) => entry.status === "rejected" && entry.reason?.status === 429);
      throw new ApiRouteError(rateLimited ? "RATE_LIMITED" : "BAD_GATEWAY", {
        message: catalogEnabled()
          ? "HeyKasa Crowd found no songs for the room's taste right now. Please try again shortly."
          : "HeyKasa Crowd could not reach YouTube right now. Please try again shortly.",
      });
    }

    const value = {
      tracks,
      owners: blended.owners,
      seeds: seeds.map(({ term, kind, owners, ownerNames }) => ({
        term,
        kind,
        owners,
        ownerNames,
        reason: seedReason({ term, ownerNames }),
      })),
    };
    writeCache(key, value);
    return NextResponse.json({ ...value, cached: false }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, "HeyKasa Crowd radio");
  }
}
