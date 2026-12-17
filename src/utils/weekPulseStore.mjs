import { createHash, createHmac } from "node:crypto";
import dbConnect from "@/utils/dbconnect";
import WeekPulse, { WeekPulseListener } from "@/models/WeekPulse";
import { catalogEnabled, getSongs } from "@/utils/catalog.mjs";
import { utcWeekKey, weekPulseExpiresAt } from "@/utils/weekPulse.mjs";
import { isYoutubeVideoId } from "@/utils/youtubeVideoId.mjs";

let warnedNoSecret = false;

// Keyed with the server secret so a marker can't be matched to an account by hashing known ids.
// Empty when no secret is configured: then nothing is counted rather than stored linkably.
export function weekPulseListener(weekKey, userId) {
  const secret = process.env.NEXTAUTH_SECRET || process.env.JWT_SECRET;
  if (!secret) return "";
  return createHmac("sha256", secret).update(`heykasa:week-pulse:v2:${weekKey}:${userId}`).digest("hex");
}

// Removes the account's markers for the current and previous UTC week (older ones have expired).
export async function deleteWeekPulseMarkers(userId, { session, now = new Date() } = {}) {
  if (!userId) return;
  const weekKeys = [utcWeekKey(now), utcWeekKey(new Date(now.getTime() - 7 * 86_400_000))];
  const or = weekKeys.flatMap((weekKey) => [
    weekPulseListener(weekKey, userId),
    // shortcut: unkeyed v1 markers from before this change; drop after they expire (January 2027).
    createHash("sha256").update(`heykasa:week-pulse:v1:${weekKey}:${userId}`).digest("hex"),
  ].filter(Boolean).map((listener) => ({ weekKey, listener })));
  await WeekPulseListener.deleteMany({ $or: or }, session ? { session } : {});
}

// One document per week and song, counted with $inc: concurrent plays never overwrite each other
// and a new song can climb past older ones. Each account counts a song at most once per UTC week,
// and with the database catalog only catalog songs count.
export async function incrementWeekPulse(videoId, userId) {
  const id = String(videoId || "").trim();
  if (!isYoutubeVideoId(id) || !userId) return;
  if (catalogEnabled() && !(await getSongs([id])).length) return;
  const now = new Date();
  const weekKey = utcWeekKey(now);
  const listener = weekPulseListener(weekKey, userId);
  if (!listener) {
    if (!warnedNoSecret) console.warn("Week on Kasa: NEXTAUTH_SECRET/JWT_SECRET is not set; plays are not counted.");
    warnedNoSecret = true;
    return;
  }
  await dbConnect();
  const expiresAt = weekPulseExpiresAt(now);
  try {
    await WeekPulseListener.create({ weekKey, id, listener, expiresAt });
  } catch (error) {
    if (error?.code === 11000) return; // Already counted for this account this week.
    throw error;
  }
  const filter = { weekKey, id };
  const update = { $inc: { plays: 1 }, $setOnInsert: { expiresAt } };
  try {
    await WeekPulse.updateOne(filter, update, { upsert: true });
  } catch (error) {
    // Two first plays of a song at once: one insert wins, the other counts on it.
    if (error?.code !== 11000) throw error;
    await WeekPulse.updateOne(filter, update);
  }
}
