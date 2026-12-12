import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import { catalogTrack } from "@/utils/catalogShape.mjs";
import { getSongs } from "@/utils/catalog.mjs";

/** The other videos of the song a video belongs to, best first: what the player tries when one can't play. */
export async function songAlternates(id) {
  await dbConnect();
  const song = await CatalogSong.findOne(
    { $or: [{ _id: id }, { alternates: id }] },
    { title: 1, artists: 1, album: 1, durationSec: 1, alternates: 1, dead: 1 },
  ).lean();
  if (!song) return [];
  const dead = song.dead || [];
  return [song._id, ...(song.alternates || [])].filter((other) => other !== id && !dead.includes(other)).map((other) => catalogTrack(song, other));
}

/** True when YouTube itself says the video is gone, private or not embeddable (oEmbed 401/403/404). */
export async function videoGone(id) {
  try {
    const watchUrl = `https://www.youtube.com/watch?v=${id}`;
    const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    return [401, 403, 404].includes(response.status);
  } catch {
    return false; // unknown is not proof
  }
}

/** Records a video YouTube confirmed unplayable; the song is broken once none of its videos plays. */
export async function markVideoDead(id) {
  await dbConnect();
  const song = await CatalogSong.findOne({ $or: [{ _id: id }, { alternates: id }] }, { dead: 1 }).lean();
  if (!song || song.dead?.includes(id) || !(await videoGone(id))) return false;
  // One atomic update, so two reports for the same song at once can't lose each other.
  await CatalogSong.updateOne({ _id: song._id }, [
    { $set: { dead: { $setUnion: [{ $ifNull: ["$dead", []] }, [id]] } } },
    { $set: { broken: { $setIsSubset: [{ $concatArrays: [["$_id"], { $ifNull: ["$alternates", []] }] }, "$dead"] } } },
  ], { updatePipeline: true });
  return true;
}

/** What a stored queue or history keeps of a track in catalog mode: its IDs, never YouTube's titles or pictures. */
export function trackRef(track) {
  if (!track?.id) return null;
  return {
    id: track.id,
    ...(track.queueEntryId ? { queueEntryId: track.queueEntryId } : {}),
    ...(track.queueSource ? { queueSource: track.queueSource } : {}),
    ...(track.source ? { source: track.source } : {}),
    ...(track.playedAt ? { playedAt: track.playedAt } : {}),
  };
}

/** Stored references with title, artist and picture read from the catalog (older entries keep what they had). */
export async function withCatalogDetails(refs) {
  const list = (Array.isArray(refs) ? refs : []).filter((ref) => ref?.id);
  if (!list.length) return [];
  const songs = new Map((await getSongs(list.map((ref) => ref.id))).map((track) => [track.id, track]));
  return list.map((ref) => ({ ...ref, ...(songs.get(ref.id) || {}) }));
}
