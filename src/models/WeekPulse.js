import mongoose from "mongoose";

// Week on Kasa: anonymous completed-play counts, one document per (ISO week, song).
// The older weekPulses collection (one capped list per week) is no longer read; it can be dropped.
const schema = new mongoose.Schema({
  weekKey: { type: String, required: true, match: /^\d{4}-W\d{2}$/ },
  id: { type: String, required: true, match: /^[A-Za-z0-9_-]{11}$/ },
  plays: { type: Number, min: 0, default: 0 },
  expiresAt: { type: Date, required: true },
});
schema.index({ weekKey: 1, id: 1 }, { unique: true });
schema.index({ weekKey: 1, plays: -1, id: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.weekPulseTrack || mongoose.model("weekPulseTrack", schema, "weekPulseTracks");
