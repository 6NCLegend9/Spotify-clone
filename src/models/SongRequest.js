import mongoose from "mongoose";

// "Request this song": answered by the nightly requests job (scripts/catalog/requests.mjs).
const schema = new mongoose.Schema(
  {
    query: { type: String, required: true, trim: true, minlength: 2, maxlength: 200 },
    queryKey: { type: String, required: true, maxlength: 200 }, // lower-cased, spaces collapsed
    user: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
    status: { type: String, enum: ["open", "added", "not-found"], default: "open" },
    songId: { type: String, match: /^[A-Za-z0-9_-]{11}$/ },
    triedAt: { type: Date }, // last night the requests job tried it; an open request waits 7 days before the next try
  },
  { timestamps: true, versionKey: false },
);

schema.index({ status: 1, createdAt: 1 });
schema.index({ user: 1, queryKey: 1 }, { unique: true });

export default mongoose.models.songRequest || mongoose.model("songRequest", schema, "songRequests");
