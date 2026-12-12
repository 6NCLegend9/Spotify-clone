import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import { catalogTrack } from "@/utils/catalogShape.mjs";

/** The other videos of the song a video belongs to, best first: what the player tries when one can't play. */
export async function songAlternates(id) {
  await dbConnect();
  const song = await CatalogSong.findOne(
    { $or: [{ _id: id }, { alternates: id }] },
    { title: 1, artists: 1, album: 1, durationSec: 1, alternates: 1 },
  ).lean();
  if (!song) return [];
  return [song._id, ...(song.alternates || [])].filter((other) => other !== id).map((other) => catalogTrack(song, other));
}
