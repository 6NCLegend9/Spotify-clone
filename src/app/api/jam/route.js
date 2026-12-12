import { randomInt } from "node:crypto";
import JamRoom from "@/models/JamRoom";
import { apiError, apiSuccess, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { getSessionUser } from "@/utils/sessionAuth";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { isRateLimited } from "@/utils/rateLimit";
import { HOST_RECONNECT_GRACE_MS, JAM_CODE_ALPHABET, JAM_CODE_LENGTH, isJamCode } from "@/utils/jam.mjs";
import { jamPublicKey } from "@/utils/jamSigning";
import {
  isJamRoomName,
  jamRoomNameKey,
  normalizeJamRoomName,
  persistentRoomExpiry,
  summarizePersistentRoom,
} from "@/utils/jamRooms.mjs";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { withCatalogDetails } from "@/utils/catalogPlayback.mjs";

export const runtime = "nodejs";

// Saved Jam queues keep IDs only in catalog mode; titles and pictures come from the catalog.
const withDetails = async (tracks) => (catalogEnabled() ? withCatalogDetails(tracks) : tracks.filter(Boolean));

function mintCode() {
  return Array.from({ length: JAM_CODE_LENGTH }, () => JAM_CODE_ALPHABET[randomInt(JAM_CODE_ALPHABET.length)]).join("");
}

function grant(room, userId, extra = {}) {
  return {
    code: room.code,
    roomId: String(room._id),
    role: room.hostId === userId ? "host" : "guest",
    startedAt: room.startedAt,
    publicKey: jamPublicKey(),
    name: room.name || "",
    persistent: Boolean(room.persistent),
    ...extra,
  };
}

function duplicateKeyOn(error, ...keys) {
  return error.code === 11000 && Object.keys(error.keyPattern || {}).length === keys.length
    && keys.every((key) => error.keyPattern[key] === 1);
}

async function createOneShot(userId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await JamRoom.create({
        code: mintCode(),
        hostId: userId,
        members: [userId],
        startedAt: Date.now(),
        expiresAt: new Date(Date.now() + 30_000),
        hostSeenAt: new Date(),
      });
    } catch (error) {
      if (!duplicateKeyOn(error, "code") || attempt === 2) throw error;
    }
  }
  return null;
}

async function reopenNamedRoom(room, userId) {
  const live = !room.closed && room.expiresAt > new Date();
  room.closed = false;
  room.members = [...new Set([userId, ...(room.members || [])])].slice(0, 50);
  room.startedAt = Date.now();
  room.expiresAt = persistentRoomExpiry();
  room.hostSeenAt = new Date();
  await room.save();
  return {
    room,
    restored: !live && Boolean(room.savedTrack?.id || room.savedQueue?.length),
  };
}

async function openNamedRoom(userId, name) {
  const roomName = normalizeJamRoomName(name);
  const nameKey = jamRoomNameKey(roomName);
  const query = { hostId: userId, nameKey, persistent: true };
  const existing = await JamRoom.findOne(query);
  if (existing) return reopenNamedRoom(existing, userId);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const room = await JamRoom.create({
        code: mintCode(),
        hostId: userId,
        members: [userId],
        startedAt: Date.now(),
        expiresAt: persistentRoomExpiry(),
        hostSeenAt: new Date(),
        persistent: true,
        name: roomName,
        nameKey,
        savedQueue: [],
        savedTrack: null,
      });
      return { room, restored: false };
    } catch (error) {
      if (duplicateKeyOn(error, "hostId", "nameKey")) {
        const winner = await JamRoom.findOne(query);
        if (winner) return reopenNamedRoom(winner, userId);
        throw error;
      }
      if (!duplicateKeyOn(error, "code") || attempt === 2) throw error;
    }
  }
  return { room: null, restored: false };
}

export async function GET(request) {
  try {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    const user = await getSessionUser(request);
    if (!user) return apiError("UNAUTHORIZED");
    const rooms = await JamRoom.find({
      hostId: String(user._id),
      persistent: true,
    }).sort({ name: 1 }).limit(12).lean();
    const current = new Map((await withDetails(rooms.map((room) => room.savedTrack))).map((track) => [track.id, track]));
    return apiSuccess(
      { rooms: rooms.map((room) => summarizePersistentRoom({ ...room, savedTrack: current.get(room.savedTrack?.id) || room.savedTrack })).filter(Boolean) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, "Jam rooms");
  }
}

export async function POST(request) {
  try {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    const user = await getSessionUser(request);
    if (!user) return apiError("UNAUTHORIZED");
    const limited = await isRateLimited(`jam-connect:${user._id}`, { windowMs: 60_000, max: 20 });
    if (limited.limited) return apiError("RATE_LIMITED", { retryAfter: limited.retryAfter });
    const body = await readRequestJson(request);
    const userId = String(user._id);

    if (body.action === "create") {
      if (isJamRoomName(body.name)) {
        const opened = await openNamedRoom(userId, body.name);
        if (!opened.room) return apiError("INTERNAL_ERROR");
        return apiSuccess({
          ...grant(opened.room, userId, {
            restored: opened.restored,
            queue: opened.restored ? await withDetails(opened.room.savedQueue || []) : undefined,
            track: opened.restored ? (await withDetails([opened.room.savedTrack]))[0] || null : undefined,
          }),
        }, { headers: { "Cache-Control": "private, no-store" } });
      }
      const room = await createOneShot(userId);
      return apiSuccess(grant(room, userId), { headers: { "Cache-Control": "private, no-store" } });
    }

    if (body.action !== "join" || !isJamCode(body.code) || body.code.length !== JAM_CODE_LENGTH) {
      return apiError("VALIDATION_ERROR");
    }
    const room = await JamRoom.findOneAndUpdate({
      code: body.code,
      closed: false,
      expiresAt: { $gt: new Date() },
      $and: [
        {
          $or: [
            { persistent: { $ne: true } },
            { hostSeenAt: { $gt: new Date(Date.now() - HOST_RECONNECT_GRACE_MS) } },
          ],
        },
        { $or: [{ members: userId }, { "members.49": { $exists: false } }] },
        { removedMembers: { $ne: userId } },
      ],
    }, { $addToSet: { members: userId } }, { returnDocument: "after" });
    if (!room) return apiError("NOT_FOUND", { message: "This Jam is no longer available or is full." });
    return apiSuccess(grant(room, userId), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, "Jam connection");
  }
}
