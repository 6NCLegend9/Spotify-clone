// One-off, after the website runs with CATALOG_SOURCE=database: removes the YouTube titles,
// channels and pictures that user data kept with no time limit (YouTube policy III.E.4).
// What stays: IDs and dates; the website reads the rest from the catalog.
// Usage: MONGODB_URL=... DB_NAME=... node scripts/catalog/strip-stored-metadata.mjs [--apply]
// Without --apply it only counts.
import mongoose from "mongoose";

if (!process.env.MONGODB_URL) throw new Error("Set MONGODB_URL (and DB_NAME) first.");
const apply = process.argv.includes("--apply");
const only = (path, fields) => ({
  $map: { input: { $ifNull: [path, []] }, as: "item", in: Object.fromEntries(fields.map((field) => [field, `$$item.${field}`])) },
});
const QUEUE_FIELDS = ["id", "queueEntryId", "queueSource"];

const jobs = [
  {
    collection: "userData",
    filter: { "songHistory.title": { $exists: true } },
    update: [{ $set: { songHistory: only("$songHistory", ["id", "source", "playedAt"]) } }],
  },
  {
    // Followed artists keep name, id and date; their pictures come from the catalog.
    collection: "userData",
    filter: { followedArtistsMeta: { $elemMatch: { thumbnail: { $nin: ["", null] } } } },
    update: [{ $set: { followedArtistsMeta: {
      $map: { input: "$followedArtistsMeta", as: "item", in: { $mergeObjects: ["$$item", { thumbnail: "" }] } },
    } } }],
  },
  {
    collection: "jamRooms",
    filter: { $or: [{ "savedQueue.title": { $exists: true } }, { "savedTrack.title": { $exists: true } }] },
    update: [{ $set: {
      savedQueue: only("$savedQueue", QUEUE_FIELDS),
      savedTrack: { $cond: [{ $ifNull: ["$savedTrack.id", false] }, Object.fromEntries(QUEUE_FIELDS.map((field) => [field, `$savedTrack.${field}`])), null] },
    } }],
  },
];

await mongoose.connect(process.env.MONGODB_URL, { dbName: process.env.DB_NAME || undefined });
for (const { collection, filter, update } of jobs) {
  const target = mongoose.connection.db.collection(collection);
  const count = await target.countDocuments(filter);
  if (apply && count) {
    const { modifiedCount } = await target.updateMany(filter, update);
    console.log(`${collection}: cleaned ${modifiedCount} of ${count}`);
  } else console.log(`${collection}: ${count} to clean${apply ? "" : " (dry run, add --apply)"}`);
}
await mongoose.disconnect();
