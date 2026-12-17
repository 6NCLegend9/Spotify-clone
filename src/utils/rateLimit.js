import crypto from "crypto";
import { getToken } from "next-auth/jwt";
import RateLimit from "@/models/RateLimit";
import dbConnect from "@/utils/dbconnect";
import { tokenOptions } from "@/utils/authToken";
import { hasSessionIdentity } from "@/utils/sessionIdentity.mjs";

const buckets = new Map();
const MAX_BUCKETS = 10_000;

function hashKey(key) {
  const secret = (
    process.env.RATE_LIMIT_SECRET
    || process.env.NEXTAUTH_SECRET
    || process.env.JWT_SECRET
    || "local-rate-limit-secret"
  );
  return crypto
    .createHmac("sha256", secret)
    .update(String(key))
    .digest("hex");
}

function windowDetails(windowMs) {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const expiresAt = windowStart + windowMs;
  return {
    now,
    windowStart,
    expiresAt,
    retryAfter: Math.max(1, Math.ceil((expiresAt - now) / 1_000)),
  };
}

function inMemoryRateLimit(keyHash, max, timing) {
  const entry = buckets.get(keyHash);
  if (!entry || timing.now >= entry.expiresAt) {
    if (buckets.size >= MAX_BUCKETS) {
      buckets.delete(buckets.keys().next().value);
    }
    buckets.set(keyHash, { count: 1, expiresAt: timing.expiresAt });
    return {
      limited: false,
      remaining: Math.max(0, max - 1),
      retryAfter: timing.retryAfter,
    };
  }

  entry.count += 1;
  return {
    limited: entry.count > max,
    remaining: Math.max(0, max - entry.count),
    retryAfter: timing.retryAfter,
  };
}

// count: false only reads the bucket (limited once it is full) without adding a hit, for limits
// that count some outcomes only (failed logins): check first, then call again with count: true.
export async function isRateLimited(
  key,
  { windowMs = 60_000, max = 20, storage = "persistent", count: countHit = true } = {},
) {
  const safeWindowMs = Math.max(1_000, Math.floor(windowMs));
  const safeMax = Math.max(1, Math.floor(max));
  const keyHash = hashKey(key);
  const timing = windowDetails(safeWindowMs);
  const memoryOnly = storage === "memory";
  const peek = (hits) => ({ limited: hits >= safeMax, remaining: Math.max(0, safeMax - hits), retryAfter: timing.retryAfter });

  if (memoryOnly || process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") {
    if (!countHit) {
      const entry = buckets.get(keyHash);
      return peek(entry && timing.now < entry.expiresAt ? entry.count : 0);
    }
    return inMemoryRateLimit(keyHash, safeMax, timing);
  }

  await dbConnect();
  const filter = {
    keyHash,
    windowStart: new Date(timing.windowStart),
  };
  if (!countHit) return peek((await RateLimit.findOne(filter).select("count").lean())?.count || 0);
  let bucket;
  try {
    bucket = await RateLimit.findOneAndUpdate(
      filter,
      {
        $inc: { count: 1 },
        $setOnInsert: { expiresAt: new Date(timing.expiresAt) },
      },
      {
        upsert: true,
        returnDocument: "after",
      },
    ).select("count").lean();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    bucket = await RateLimit.findOneAndUpdate(
      filter,
      { $inc: { count: 1 } },
      { returnDocument: "after" },
    ).select("count").lean();
    if (!bucket) throw error;
  }

  const count = bucket?.count || 1;
  return {
    limited: count > safeMax,
    remaining: Math.max(0, safeMax - count),
    retryAfter: timing.retryAfter,
  };
}

function normalizeRateLimitScope(scope) {
  return String(scope || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

// Works with a Request (Headers) and with NextAuth's authorize() request (plain header object).
export function clientAddress(request) {
  const headers = request?.headers;
  const header = (name) => (typeof headers?.get === "function" ? headers.get(name) : headers?.[name]);
  return String(header("x-forwarded-for") || "").split(",")[0].trim()
    || String(header("x-real-ip") || "").trim()
    || "unknown";
}

// userId: a signed-in caller gets a bucket of their own, so people sharing one IP (a school,
// an office, a mobile carrier) do not use up each other's limit. Guests share the IP bucket.
export function getClientKey(request, scope = "", userId = "") {
  const client = userId ? `user:${userId}` : clientAddress(request);
  const pathname = request.nextUrl?.pathname || "request";
  const safeScope = normalizeRateLimitScope(scope);
  return safeScope
    ? `${pathname}:${safeScope}:${client}`
    : `${pathname}:${client}`;
}

// The signed-in account id from the session cookie, without a database read, so the limiter
// still runs before any database work. "" for guests and for unreadable cookies.
export async function rateLimitUserId(request) {
  try {
    const token = await getToken(tokenOptions(request));
    return hasSessionIdentity(token) ? token.id : "";
  } catch {
    return "";
  }
}
