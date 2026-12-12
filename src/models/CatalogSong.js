import mongoose from "mongoose";
import catalogDb from "./catalogDb.js";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const artistSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, maxlength: 200 },
    mbid: { type: String, match: MBID },
  },
  { _id: false },
);

// One song of HeyKasa's own catalog (filled nightly from open data, see scripts/catalog/).
const schema = new mongoose.Schema(
  {
    // The YouTube video ID: the key libraries, playlists and history already store.
    _id: { type: String, match: VIDEO_ID },
    mbid: { type: String, match: MBID, index: true },
    discogsMasterId: { type: Number, min: 1, validate: Number.isSafeInteger },
    title: { type: String, required: true, maxlength: 300 },
    artists: { type: [artistSchema], default: [], validate: (values) => values.length <= 20 },
    album: {
      title: { type: String, maxlength: 300 },
      mbid: { type: String, match: MBID },
      year: { type: Number, min: 1800, max: 2200 },
    },
    durationSec: { type: Number, min: 1, max: 86_400 },
    // From AcousticBrainz: median tempo of its analyses, and the Camelot key (minor "A", major "B": 8A = A minor, 8B = C major).
    bpm: { type: Number, min: 40, max: 250 },
    key: { type: String, match: /^(?:[1-9]|1[0-2])[AB]$/ },
    genres: { type: [String], default: [], validate: (values) => values.length <= 20 },
    popularity: { type: Number, min: 0, default: 0 },
    // Other videos of the same recording, tried when the main one can't play.
    alternates: {
      type: [{ type: String, match: VIDEO_ID }],
      default: [],
      validate: (values) => values.length <= 10,
    },
    isVideo: { type: Boolean, default: false },
    // youtube-api rows must be refreshed or deleted within 30 days (YouTube policy III.E.4).
    source: { type: String, enum: ["musicbrainz", "wikidata", "discogs", "youtube-api"], required: true },
    fetchedAt: { type: Date, required: true },
    // Video IDs (main or alternate) YouTube confirmed unplayable; broken = none of the song's videos plays.
    dead: { type: [{ type: String, match: VIDEO_ID }], default: [], validate: (values) => values.length <= 11 },
    broken: { type: Boolean, default: false },
    // A "Request this song" added or linked it: the import keeps it even below its cap.
    requested: { type: Boolean },
  },
  { timestamps: true, versionKey: false },
);

schema.index({ alternates: 1 });
schema.index({ "artists.mbid": 1, popularity: -1 });
schema.index({ "album.mbid": 1, popularity: -1 });
schema.index({ popularity: -1 });
schema.index({ genres: 1, popularity: -1 });
schema.index({ source: 1, fetchedAt: 1 });

export default catalogDb.models.catalogSong || catalogDb.model("catalogSong", schema, "catalogSongs");
