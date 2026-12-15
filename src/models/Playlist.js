import mongoose from "mongoose";
import { MAX_PLAYLIST_ITEMS, PLAYLIST_ENTRY_ID, PLAYLIST_TRACK_ID } from "../utils/playlistItems.mjs";
import { BAR_CHOICES, DEFAULT_MIX, MIX_STYLES } from "../utils/transitions.mjs";

const itemSchema = new mongoose.Schema({
  entryId: { type: String, required: true, maxlength: 128, match: PLAYLIST_ENTRY_ID },
  id: { type: String, required: true, match: PLAYLIST_TRACK_ID },
  addedAt: { type: Date, default: null },
}, { _id: false });

const fileSchema = new mongoose.Schema(
  {
    name: {
        type: String,
        required: true,
        maxlength: 80,
    },
    description: { type: String, default: "", maxlength: 300 },
    songs: {
      type: [String],
      default: [],
      validate: (values) => values.length <= 500 && values.every((id) => /^[A-Za-z0-9_-]{11}$/.test(id)),
    },
    items: {
      type: [itemSchema],
      default: undefined,
      validate: (items) => !items || (items.length <= MAX_PLAYLIST_ITEMS
        && new Set(items.map((item) => item.entryId)).size === items.length),
    },
    songAddedAt: {
        type: Map,
        of: Date,
        default: {}
    },
    songDurations: { type: Map, of: { type: Number, min: 1, max: 86400 }, default: {} },
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "user"
    },
    collaborators: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "user"
      }
    ],
    // Invited by the owner, not yet accepted: no access and not in their library.
    pendingCollaborators: [
      {
        _id: false,
        user: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
        invitedAt: { type: Date, required: true },
      }
    ],
    // Who declined an invite here and when: re-invites within 30 days are skipped. Never serialized.
    declinedInvites: [
      {
        _id: false,
        user: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
        declinedAt: { type: Date, required: true },
      }
    ],
    visibility: {
      type: String,
      enum: ["public", "private"],
      default: "private"
    },
    pinned: {
      type: Boolean,
      default: false
    },
    // Library folder name chosen by the owner; "" means not in a folder.
    folder: {
      type: String,
      default: "",
      maxlength: 40,
      trim: true
    },
    smartShuffle: {
      type: Boolean,
      default: false
    },
    // Playlist Mix: how its songs change over ("off" = the global transition setting).
    mix: {
      style: { type: String, enum: MIX_STYLES, default: DEFAULT_MIX.style },
      bars: { type: Number, enum: BAR_CHOICES, default: DEFAULT_MIX.bars },
    },
    category: {
      type: String,
      enum: ["Sports", "Workout", "Chill", "Party", "Romance", "Gaming", "Hip-Hop", "Pop", "Rock"],
      default: "Pop",
    },
    subgenre: {
      type: String,
      default: "",
      maxlength: 48,
    },
    coverImage: {
      type: String,
      default: "",
      maxlength: 320000,
    },
    likedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "user",
      },
    ],
  },
  { timestamps: true, optimisticConcurrency: true, toJSON: { flattenMaps: true } }
);

fileSchema.index({ user: 1, updatedAt: -1 });
fileSchema.index({ collaborators: 1 });
fileSchema.index({ "pendingCollaborators.user": 1 });
fileSchema.index({ "declinedInvites.user": 1 });
fileSchema.index({ likedBy: 1 });

export default mongoose.models.playlist || mongoose.model("playlist", fileSchema, "playlist");
