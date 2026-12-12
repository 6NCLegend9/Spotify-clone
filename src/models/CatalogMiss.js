import mongoose from "mongoose";
import catalogDb from "./catalogDb.js";

// A library song the catalog doesn't have yet: queued by /api/youtube-videos (video IDs only, no
// user or title) and imported or dropped by the nightly requests job (scripts/catalog/requests.mjs).
const schema = new mongoose.Schema(
  {
    _id: { type: String, match: /^[A-Za-z0-9_-]{11}$/ }, // YouTube video ID
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
  },
  { versionKey: false },
);

schema.index({ firstSeenAt: 1 });

export default catalogDb.models.catalogMiss || catalogDb.model("catalogMiss", schema, "catalogMisses");
