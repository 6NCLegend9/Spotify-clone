import dbConnect from "@/utils/dbconnect";
import WeekPulse from "@/models/WeekPulse";
import { utcWeekKey, weekPulseExpiresAt } from "@/utils/weekPulse.mjs";
import { isYoutubeVideoId } from "@/utils/youtubeVideoId.mjs";

// One document per week and song, counted with $inc: concurrent plays never overwrite each other
// and a new song can climb past older ones.
export async function incrementWeekPulse(videoId) {
  const id = String(videoId || "").trim();
  if (!isYoutubeVideoId(id)) return;
  await dbConnect();
  const now = new Date();
  const filter = { weekKey: utcWeekKey(now), id };
  const update = { $inc: { plays: 1 }, $setOnInsert: { expiresAt: weekPulseExpiresAt(now) } };
  try {
    await WeekPulse.updateOne(filter, update, { upsert: true });
  } catch (error) {
    // Two first plays of a song at once: one insert wins, the other counts on it.
    if (error?.code !== 11000) throw error;
    await WeekPulse.updateOne(filter, update);
  }
}
