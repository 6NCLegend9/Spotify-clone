import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import { catalogTrack } from "@/utils/catalogShape.mjs";
import { getSongs, oembedTracks } from "@/utils/catalog.mjs";

/** The other videos of the song a video belongs to, best first: what the player tries when one can't play. */
export async function songAlternates(id) {
  await dbConnect();
  const song = await CatalogSong.findOne(
    { $or: [{ _id: id }, { alternates: id }] },
    { title: 1, artists: 1, album: 1, durationSec: 1, bpm: 1, key: 1, alternates: 1, dead: 1 },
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

/**
 * Stored references with title, artist and picture filled in: from the catalog, then from YouTube's
 * oEmbed for songs the catalog lacks. missingOnly fills only entries stored without a title.
 */
export async function withCatalogDetails(refs, { missingOnly = false } = {}) {
  const list = (Array.isArray(refs) ? refs : []).filter((ref) => ref?.id);
  const wanted = [...new Set(list.filter((ref) => !missingOnly || !ref.title).map((ref) => ref.id))];
  if (!wanted.length) return list;
  const songs = new Map((await getSongs(wanted)).map((track) => [track.id, track]));
  const unknown = wanted.filter((id) => !songs.has(id) && !list.find((ref) => ref.id === id)?.title);
  for (const track of await oembedTracks(unknown.slice(0, 50))) songs.set(track.id, track);
  return list.map((ref) => ({ ...ref, ...(songs.get(ref.id) || {}) }));
}
