import mongoose from "mongoose";
import { BAR_CHOICES, TRANSITION_STYLES } from "../utils/transitions.mjs";
import { MAX_SAVED_TRANSITIONS, VIDEO_ID } from "../utils/transitionStore.mjs";

const fileSchema = new mongoose.Schema(
    {
        favourites: {
            type: [String],
            default: [],
            validate: (values) => values.length <= 500,
        },
        favouriteAddedAt: {
            type: Map,
            of: Date,
            default: {}
        },
        favouriteDurations: { type: Map, of: { type: Number, min: 1, max: 86400 }, default: {} },
        songHistory: {
            type: Array,
            default: []
        },
        completedPlays: {
            type: [String],
            default: []
        },
        listeningEvents: {
            type: [{ _id: false, eventId: String, id: String, event: String, startedAt: Number, endedAt: Number, listenedSeconds: Number }],
            default: [],
            validate: (values) => values.length <= 1000,
        },
        // Friends are mutual: both accounts list each other. The code is the private invite link.
        friends: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: "user" }], default: [], validate: (values) => values.length <= 200 },
        friendCode: { type: String, index: { unique: true, sparse: true } },
        // Opt-in yearly totals for "Your Year"; written only while listening insights are on.
        yearStats: {
            type: [{
                _id: false,
                year: Number,
                seconds: { type: Number, min: 0 },
                plays: { type: Number, min: 0 },
                months: { type: [Number], validate: (values) => values.length <= 12 },
                tracks: { type: [{ _id: false, id: String, plays: Number, seconds: Number }], validate: (values) => values.length <= 200 },
            }],
            default: [],
            validate: (values) => values.length <= 2,
        },
        searches: {
            type: [String],
            default: []
        },
        skippedTracks: {
            type: [String],
            default: []
        },
        playlists: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "playlist"
            }
        ],
        likedPlaylists: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "playlist"
            }
        ],
        language: {
            type: Array,
            default: []
        },
        genres: {
            type: [String],
            default: []
        },
        genreIds: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "genre"
            }
        ],
        tags: {
            type: [String],
            default: []
        },
        tagIds: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "tag"
            }
        ],
        followedArtists: {
            type: [String],
            default: []
        },
        seenNotificationIds: {
            type: [String],
            default: [],
            validate: (values) => values.length <= 200,
        },
        followedArtistsMeta: {
            type: [
                {
                    _id: false,
                    name: { type: String, default: "" },
                    channelId: { type: String, default: "" },
                    thumbnail: { type: String, default: "" },
                    followedAt: { type: Date, default: Date.now },
                },
            ],
            default: [],
        },
        notInterested: {
            type: [String],
            default: []
        },
        snoozedTracks: {
            type: [String],
            default: []
        },
        snoozedUntil: { type: Map, of: Date, default: {} },
        // Song-to-song transitions the user saved in the editor; oldest dropped past the cap.
        transitions: {
            type: [{
                _id: false,
                from: { type: String, required: true, match: VIDEO_ID },
                to: { type: String, required: true, match: VIDEO_ID },
                style: { type: String, required: true, enum: TRANSITION_STYLES },
                bars: { type: Number, required: true, enum: BAR_CHOICES },
                updatedAt: { type: Date, default: Date.now },
            }],
            default: [],
            validate: (values) => values.length <= MAX_SAVED_TRANSITIONS,
        },
        explicitContent: {
            type: Boolean,
            default: false
        },
        settings: {
            eqPreset: { type: String, default: "Flat / Neutral" },
            eqBands: { type: [Number], default: [0, 0, 0, 0, 0, 0], validate: (bands) => bands.length === 6 },
            equalizer: {
                enabled: { type: Boolean, default: false },
                preset: { type: String, default: "Flat" },
                bands: { type: [Number], default: [0, 0, 0, 0, 0, 0], validate: (bands) => bands.length === 6 },
            },
            dataSaver: { type: Boolean, default: false },
            audioOnly: { type: Boolean, default: false },
            wifiOnlyDownloads: { type: Boolean, default: false },
            normalization: { type: String, enum: ["quiet", "normal", "loud"], default: "normal" },
            normalizeLoudness: { type: Boolean, default: false },
            monoAudio: { type: Boolean, default: false },
            explicitContent: { type: Boolean, default: false },
            privateSession: { type: Boolean, default: false },
            listeningInsights: { type: Boolean, default: false },
            syncedLyrics: { type: Boolean, default: true },
            pictureInPicture: { type: Boolean, default: true },
            masterVolume: { type: Number, min: 0, max: 1, default: 1 },
            keyboardShortcuts: { type: Boolean, default: true },
            captions: { type: Boolean, default: false },
            fadeEnabled: { type: Boolean, default: true },
            fadeSeconds: { type: Number, min: 0, max: 12, default: 0.8 },
            crossfadeSeconds: { type: Number, min: 0, max: 6, default: 0 },
            transitionStyle: { type: String, enum: ["auto", "fade", "rise", "blend"], default: "auto" },
            discordPresence: { type: Boolean, default: false },
            discordPresenceConsent: { type: Boolean, default: false },
            browserNotifications: { type: Boolean, default: false },
            shareListening: { type: Boolean, default: false },
            kasaMixBlend: { type: String, enum: ["familiar", "balanced", "new"], default: "balanced" },
            kasaMixLength: { type: Number, enum: [25, 50, 100], default: 50 },
            kasaMixSkipArtists: { type: [String], default: [], validate: (values) => values.length <= 20 },
        },
    },
    { timestamps: true, toJSON: { flattenMaps: true } }
);

fileSchema.index({ playlists: 1 });
fileSchema.index({ likedPlaylists: 1 });

export default mongoose.models.userData || mongoose.model("userData", fileSchema, "userData");
