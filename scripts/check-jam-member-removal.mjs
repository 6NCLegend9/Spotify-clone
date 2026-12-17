import assert from "node:assert/strict";
import test from "node:test";
import { jamEventRole } from "../src/utils/jamAuthorization.mjs";
import { signedJamChannel } from "../src/utils/jamSignedChannel.mjs";

// Host removal: only the host may remove, a removed account loses every
// member event, and clients drop the removed participant from presence.
const future = new Date(Date.now() + 60_000);
const room = { hostId: "host", members: ["host", "guest-a", "guest-b"], closed: false, expiresAt: future };

test("only the host may send member-removed", () => {
  assert.equal(jamEventRole(room, "host", "member-removed"), "host");
  assert.equal(jamEventRole(room, "guest-a", "member-removed"), null);
  assert.equal(jamEventRole(room, "stranger", "member-removed"), null);
});

test("a removed account is denied heartbeat, enqueue and every other event", () => {
  const after = { ...room, members: ["host", "guest-b"], removedMembers: ["guest-a"] };
  for (const event of ["heartbeat", "enqueue", "join-request", "sync-request", "aux-control", "member-left"]) {
    assert.equal(jamEventRole(after, "guest-a", event), null, event);
    assert.equal(jamEventRole(after, "guest-b", event), "guest", event);
  }
});

const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const grant = { publicKey: await crypto.subtle.exportKey("jwk", keys.publicKey), roomId: "room-a" };
async function envelope(event, senderId, payload) {
  const message = JSON.stringify({ roomId: grant.roomId, event, senderId, id: crypto.randomUUID(), at: Date.now(), payload });
  const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(message))).toString("base64url");
  return { message, signature };
}

test("a signed member-removed delivery drops the target from presence", async () => {
  const deliveries = new Map();
  const raw = {
    on(type, filter, handler) { deliveries.set(filter.event, handler); return raw; },
    subscribe() { return raw; },
    async send() { return "ok"; },
  };
  const channel = await signedJamChannel(raw, grant);
  const removed = [];
  let presenceChanges = 0;
  channel
    .on("broadcast", { event: "heartbeat" }, () => {})
    .on("broadcast", { event: "member-removed" }, ({ payload }) => removed.push(payload.targetId))
    .on("presence", { event: "sync" }, () => { presenceChanges += 1; })
    .subscribe(() => {});
  await deliveries.get("heartbeat")({ payload: await envelope("heartbeat", "guest-a", { name: "A" }) });
  await deliveries.get("heartbeat")({ payload: await envelope("heartbeat", "guest-b", { name: "B" }) });
  assert.deepEqual(Object.keys(channel.presenceState()).sort(), ["guest-a", "guest-b"]);
  await deliveries.get("member-removed")({ payload: await envelope("member-removed", "host", { targetId: "guest-a" }) });
  assert.deepEqual(removed, ["guest-a"]);
  assert.deepEqual(Object.keys(channel.presenceState()), ["guest-b"]);
  assert.equal(presenceChanges, 3);
});

test("an unsigned or forged member-removed delivery is ignored", async () => {
  const deliveries = new Map();
  const raw = { on(type, filter, handler) { deliveries.set(filter.event, handler); return raw; }, subscribe() { return raw; }, async send() { return "ok"; } };
  const channel = await signedJamChannel(raw, grant);
  const removed = [];
  channel.on("broadcast", { event: "heartbeat" }, () => {})
    .on("broadcast", { event: "member-removed" }, ({ payload }) => removed.push(payload.targetId)).subscribe(() => {});
  await deliveries.get("heartbeat")({ payload: await envelope("heartbeat", "guest-a", { name: "A" }) });
  const forged = await envelope("member-removed", "host", { targetId: "guest-a" });
  forged.message = forged.message.replace("guest-a", "guest-b");
  await deliveries.get("member-removed")({ payload: forged });
  await deliveries.get("member-removed")({ payload: { message: "{}", signature: "x" } });
  assert.deepEqual(removed, []);
  assert.deepEqual(Object.keys(channel.presenceState()), ["guest-a"]);
});
