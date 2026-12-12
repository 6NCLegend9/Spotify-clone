import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import { catalogTrack } from "@/utils/catalogShape.mjs";
import { getSongs } from "@/utils/catalog.mjs";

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
