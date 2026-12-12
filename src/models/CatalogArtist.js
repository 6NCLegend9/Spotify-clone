import mongoose from "mongoose";
import catalogDb from "./catalogDb.js";

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const schema = new mongoose.Schema(
  {
    _id: { type: String, match: MBID }, // MusicBrainz artist ID
    name: { type: String, required: true, maxlength: 200 },
    aliases: { type: [String], default: [], validate: (values) => values.length <= 20 },
    genres: { type: [String], default: [], validate: (values) => values.length <= 20 },
    popularity: { type: Number, min: 0, default: 0 },
    songCount: { type: Number, min: 0, default: 0 },
    similar: { type: [{ type: String, match: MBID }], default: [], validate: (values) => values.length <= 50 },
    similarAt: { type: Date }, // when the requests job last filled similar from ListenBrainz (every 30 days)
    // From MusicBrainz, so old /artist/UC... links and followed artists still find the artist.
    youtubeChannelId: { type: String, match: /^UC[A-Za-z0-9_-]{22}$/ },
    fetchedAt: { type: Date }, // last import that saw this artist
  },
  { timestamps: true, versionKey: false },
);

schema.index({ youtubeChannelId: 1 }, { sparse: true });
schema.index({ popularity: -1 });
schema.index({ genres: 1, popularity: -1 });

export default catalogDb.models.catalogArtist || catalogDb.model("catalogArtist", schema, "catalogArtists");
