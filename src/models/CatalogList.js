import mongoose from "mongoose";
import catalogDb from "./catalogDb.js";

// Lists rebuilt nightly from the catalog: top songs, per genre, per decade, new releases.
const schema = new mongoose.Schema(
  {
    _id: { type: String, match: /^[a-z0-9:-]{1,60}$/ }, // e.g. "top", "genre:rock", "decade:1990s", "new"
    title: { type: String, required: true, maxlength: 120 },
    kind: { type: String, enum: ["top", "genre", "decade", "new"], required: true },
    songs: {
      type: [{ type: String, match: /^[A-Za-z0-9_-]{11}$/ }],
      default: [],
      validate: (values) => values.length <= 200,
    },
  },
  { timestamps: true, versionKey: false },
);

export default catalogDb.models.catalogList || catalogDb.model("catalogList", schema, "catalogLists");
