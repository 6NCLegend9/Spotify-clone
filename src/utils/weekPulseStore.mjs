import { createHash } from "node:crypto";
import dbConnect from "@/utils/dbconnect";
import WeekPulse, { WeekPulseListener } from "@/models/WeekPulse";
import { catalogEnabled, getSongs } from "@/utils/catalog.mjs";
import { utcWeekKey, weekPulseExpiresAt } from "@/utils/weekPulse.mjs";
import { isYoutubeVideoId } from "@/utils/youtubeVideoId.mjs";

// One document per week and song, counted with $inc: concurrent plays never overwrite each other
// and a new song can climb past older ones. Each account counts a song at most once per UTC week,
// and with the database catalog only catalog songs count.
export async function incrementWeekPulse(videoId, userId) {
  const id = String(videoId || "").trim();
  if (!isYoutubeVideoId(id) || !userId) return;
  if (catalogEnabled() && !(await getSongs([id])).length) return;
  await dbConnect();
  const now = new Date();
  const weekKey = utcWeekKey(now);
  const expiresAt = weekPulseExpiresAt(now);
  const listener = createHash("sha256").update(`heykasa:week-pulse:v1:${weekKey}:${userId}`).digest("hex");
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
