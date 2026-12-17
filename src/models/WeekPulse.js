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

// One marker per (week, song, listener) so an account counts a song at most once a week.
// listener is an HMAC (server secret) of week + account id, so markers can't be joined across weeks
// or matched to an account without the secret.
const listenerSchema = new mongoose.Schema({
  weekKey: { type: String, required: true, match: /^\d{4}-W\d{2}$/ },
  id: { type: String, required: true, match: /^[A-Za-z0-9_-]{11}$/ },
  listener: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  expiresAt: { type: Date, required: true },
});
listenerSchema.index({ weekKey: 1, id: 1, listener: 1 }, { unique: true });
listenerSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// Account deletion and turning listening insights off delete by (week, listener).
listenerSchema.index({ listener: 1, weekKey: 1 });

export const WeekPulseListener = mongoose.models.weekPulseListener
  || mongoose.model("weekPulseListener", listenerSchema, "weekPulseListeners");
export default mongoose.models.weekPulseTrack || mongoose.model("weekPulseTrack", schema, "weekPulseTracks");
