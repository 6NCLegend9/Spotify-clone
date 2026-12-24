import assert from "node:assert/strict";
import test from "node:test";
import { nowPlayingUpdate } from "../src/utils/androidNowPlaying.mjs";

const playing = { positionMs: 0, playing: true, buffering: false, at: 0 };

test("normal playback with 5-second position saves sends nothing", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, positionMs: 5000, moved: true, sinceMoveMs: 0, now: 5000 }), null);
  assert.equal(nowPlayingUpdate({ sent: playing, moved: false, sinceMoveMs: 5500, now: 10500 }), null);
});

test("a seek is reported once", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, positionMs: 60000, moved: true, sinceMoveMs: 0, now: 5000 }), "ready");
  const paused = { ...playing, playing: false, positionMs: 30000 };
  assert.equal(nowPlayingUpdate({ sent: paused, positionMs: 90000, moved: true, sinceMoveMs: 0, now: 40000 }), "ready");
});

test("a stall shows buffering, and the next movement shows ready", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, moved: false, sinceMoveMs: 9000, now: 9000 }), "buffering");
  const buffering = { ...playing, buffering: true };
  assert.equal(nowPlayingUpdate({ sent: buffering, moved: false, sinceMoveMs: 20000, now: 20000 }), null);
  assert.equal(nowPlayingUpdate({ sent: buffering, positionMs: 5000, moved: true, sinceMoveMs: 0, now: 21000 }), "ready");
});

test("a paused track never shows buffering", () => {
  assert.equal(nowPlayingUpdate({ sent: { ...playing, playing: false }, moved: false, sinceMoveMs: 60000, now: 60000 }), null);
});

test("the Arcade allow-list never reaches browser code", async () => {
  const { readFile } = await import("node:fs/promises");
  const { readdir } = await import("node:fs/promises");
  const importers = [];
  for (const entry of await readdir("src", { recursive: true })) {
    if (!/\.[cm]?[jt]sx?$/.test(entry)) continue;
    const file = "src/" + entry.replaceAll("\\", "/");
    if ((await readFile(file, "utf8")).includes("arcadeAccess")) importers.push(file);
  }
  importers.sort();
  assert.deepEqual(importers, ["src/app/arcade/layout.js", "src/utils/authOptions.js"],
    "Only server files may import the list; client code reads session.user.arcade");
  for (const file of importers) {
    assert.doesNotMatch(await readFile(file, "utf8"), /^["']use client["']/m, `${file} must stay server-only`);
  }
});

// --- Server audit fixes (Dec 2026) ---
import crypto from "node:crypto";
import { readFileSync as readSource } from "node:fs";
import ts from "typescript";
import * as identities from "../src/utils/sessionIdentity.mjs";
import * as authErrors from "../src/utils/authErrors.js";
import { errorLogDetails } from "../src/utils/apiResponseCore.mjs";

const esm = (value) => ({ __esModule: true, default: value });
function loadServer(file, dependencies, env = {}) {
  const source = ts.transpileModule(readSource(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "process", source)((name) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`);
    return dependencies[name];
  }, loaded, loaded.exports, { env });
  return loaded.exports;
}
const USER_ID = "0123456789abcdef01234567";
function limiter(token = null) {
  return loadServer("../src/utils/rateLimit.js", {
    crypto: esm(crypto), "next-auth/jwt": { getToken: async () => token },
    "@/models/RateLimit": esm({}), "@/utils/dbconnect": esm(async () => {}),
    "@/utils/authToken": { tokenOptions: (req) => ({ req }) }, "@/utils/sessionIdentity.mjs": identities,
  }, { NODE_ENV: "test" });
}

test("rate-limit keys: signed-in callers by account id, guests by address, NextAuth plain headers too", async () => {
  const request = new Request("https://heykasa.test/api/lyrics", { headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" } });
  const guest = limiter();
  assert.equal(await guest.rateLimitUserId(request), "");
  assert.equal(guest.getClientKey(request), "request:203.0.113.9");
  const signedIn = limiter({ id: USER_ID, sub: USER_ID, sessionVersion: 0 });
  const userId = await signedIn.rateLimitUserId(request);
  assert.equal(userId, USER_ID);
  assert.equal(signedIn.getClientKey(request, "youtube-radio", userId), `request:youtube-radio:user:${USER_ID}`);
  assert.equal(await limiter({ id: "not-an-account" }).rateLimitUserId(request), "", "a token without a session identity is a guest");
  assert.equal(guest.clientAddress({ headers: { "x-real-ip": "198.51.100.7" } }), "198.51.100.7");
  assert.equal(guest.clientAddress({ headers: {} }), "unknown");
});

test("login lockout: a stranger cannot lock the owner out; per-email and failed-tries-per-address ceilings", async () => {
  const rateLimit = limiter();
  const { authOptions } = loadServer("../src/utils/authOptions.js", {
    "next-auth/providers/credentials": esm((options) => options),
    "next-auth/providers/google": esm(() => null),
    // good*@ accounts exist with the password "Right-password-1!".
    "@/models/User": esm({ findOne: ({ email }) => ({ select: async () => (email.startsWith("good") ? { email, password: "hash", isVerified: true } : null) }) }),
    "@/models/UserData": esm({}),
    bcryptjs: esm({ compare: async (password) => password === "Right-password-1!" }),
    "@/utils/dbconnect": esm(async () => {}),
    "@/utils/rateLimit": rateLimit,
    "@/utils/authErrors": authErrors,
    "@/utils/userAccount": { ensureUserData: async () => {} },
    "@/utils/siteConfig": { GOOGLE_SIGN_IN_ENABLED: false },
    "@/utils/sessionAuth": { resolveSessionUser: async () => null, SessionLookupUnavailableError: class extends Error {} },
    "@/utils/sessionIdentity.mjs": identities,
    "@/utils/appOrigin.mjs": {}, "@/utils/trustedOrigin": {},
    "@/utils/diagnostics.mjs": { logServerDiagnostic: () => {} },
    "@/utils/arcadeAccess": {},
  }, { NODE_ENV: "test" });
  const [provider] = authOptions.providers;
  const attempt = async (email, ip, password = "Wrong-password-1!") => {
    try {
      await provider.authorize({ email, password }, { headers: ip ? { "x-forwarded-for": ip } : {} });
    } catch (error) {
      return error.code || error.message;
    }
    return "signed in";
  };
  const { invalidCredentials, rateLimited } = authErrors.AUTH_FAILURE_CODES;
  for (let i = 0; i < 10; i += 1) assert.equal(await attempt("owner@example.invalid", "203.0.113.66"), invalidCredentials);
  assert.equal(await attempt("owner@example.invalid", "203.0.113.66"), rateLimited);
  assert.equal(await attempt("owner@example.invalid", "198.51.100.20"), invalidCredentials, "the owner's own address is not locked");
  // 10 failures so far from .66 (the rate-limited try is not a failed guess); 40 more reach the ceiling.
  for (let i = 0; i < 40; i += 1) assert.equal(await attempt(`spray${i}@example.invalid`, "203.0.113.66"), invalidCredentials);
  assert.equal(await attempt("another@example.invalid", "203.0.113.66"), rateLimited, "50 failed tries per address per 15 minutes");
  assert.equal(await attempt("good0@example.invalid", "203.0.113.66", "Right-password-1!"), rateLimited, "the ceiling holds for right passwords too");

  // 60 people behind one school address sign in fine: successful sign-ins do not count.
  for (let i = 0; i < 60; i += 1) assert.equal(await attempt(`good${i}@example.invalid`, "198.51.100.77", "Right-password-1!"), "signed in");
  assert.equal(await attempt("typo@example.invalid", "198.51.100.77"), invalidCredentials);

  // One account guessed from many addresses: 100 tries per email per 15 minutes.
  for (let i = 0; i < 100; i += 1) assert.equal(await attempt("victim@example.invalid", `192.0.2.${i}`), invalidCredentials);
  assert.equal(await attempt("victim@example.invalid", "192.0.2.200"), rateLimited);

  // No address: no shared per-address bucket (per-account limits still apply).
  for (let i = 0; i < 60; i += 1) assert.equal(await attempt(`noaddress${i}@example.invalid`, ""), invalidCredentials);
});

test("session: a database blip keeps the signed identity (lookupUnavailable), a revoked session is still rejected", async () => {
  class SessionLookupUnavailableError extends Error {}
  let lookup = async () => { throw new SessionLookupUnavailableError("down"); };
  const { authOptions } = loadServer("../src/utils/authOptions.js", {
    "next-auth/providers/credentials": esm((options) => options),
    "next-auth/providers/google": esm(() => null),
    "@/models/User": esm({}), "@/models/UserData": esm({}), bcryptjs: esm({}),
    "@/utils/dbconnect": esm(async () => {}),
    "@/utils/rateLimit": { clientAddress: () => "unknown", isRateLimited: async () => ({ limited: false }) },
    "@/utils/authErrors": authErrors,
    "@/utils/userAccount": { ensureUserData: async () => {} },
    "@/utils/siteConfig": { GOOGLE_SIGN_IN_ENABLED: false },
    "@/utils/sessionAuth": { resolveSessionUser: (token) => lookup(token), SessionLookupUnavailableError },
    "@/utils/sessionIdentity.mjs": identities,
    "@/utils/appOrigin.mjs": {}, "@/utils/trustedOrigin": {},
    "@/utils/diagnostics.mjs": { logServerDiagnostic: () => {} },
    "@/utils/arcadeAccess": { canUseArcade: () => false },
  }, { NODE_ENV: "test" });
  const { jwt, session } = authOptions.callbacks;
  const signed = { id: USER_ID, sub: USER_ID, sessionVersion: 2, email: "owner@example.invalid", userName: "Owner" };
  const blip = await jwt({ token: signed });
  assert.equal(blip.sessionLookupUnavailable, true);
  const kept = await session({ session: { user: {} }, token: blip });
  assert.ok(kept, "a database blip must not look like a sign-out");
  assert.deepEqual([kept.user.id, kept.user.email, kept.user.name, kept.user.lookupUnavailable], [USER_ID, "owner@example.invalid", "Owner", true]);

  lookup = async () => ({ _id: USER_ID });
  const recovered = await jwt({ token: blip });
  assert.equal(recovered.sessionLookupUnavailable, undefined);
  assert.equal((await session({ session: { user: {} }, token: recovered })).user.lookupUnavailable, undefined);

  lookup = async () => null; // sessionVersion bumped: the database says this session is revoked.
  await assert.rejects(jwt({ token: blip }), /no longer valid/);
});

test("unexpected API errors log their name, code and message without connection-string credentials", () => {
  const error = Object.assign(new Error(`connect failed for mongodb+srv://admin:s3cr3t@cluster0.example.net/app and mongodb://u:p@10.0.0.2:27017 ${"x ".repeat(200)}`), { name: "MongoServerSelectionError", code: "ECONNREFUSED" });
  const details = errorLogDetails(error, "get playlists");
  assert.equal(details.context, "get playlists");
  assert.equal(details.name, "MongoServerSelectionError");
  assert.equal(details.errorCode, "ECONNREFUSED");
  assert.equal(details.message.length, 200);
  assert.match(details.message, /mongodb\+srv:\/\/cluster0\.example\.net\/app/);
  assert.doesNotMatch(JSON.stringify(details), /s3cr3t|admin:|u:p@/);
  assert.equal(errorLogDetails("plain", "x").message, "plain");
});

test("unexpected API error logs hide emails, tokens and user input", () => {
  const message = (text) => errorLogDetails(new Error(text), "x").message;
  assert.equal(message("no user for Jane.Doe+kasa@mail.example.co.uk, retry"), "no user for [email], retry");
  assert.equal(message(`bad token ${"aB3_-".repeat(7)}x end`), "bad token [token] end");
  assert.equal(message(`id ${"a".repeat(31)} kept`), `id ${"a".repeat(31)} kept`, "shorter runs (ids, words) stay");
  assert.equal(message('E11000 duplicate key error collection: app.users index: email_1 dup key: { email: "qa@example.invalid" }'),
    "E11000 duplicate key error collection: app.users index: email_1 dup key: [redacted]");
  assert.equal(message('Cast to ObjectId failed for value "my secret note" (type string) at path "_id" for model "Playlist"'),
    'Cast to ObjectId failed for value [redacted] (type string) at path "_id" for model "Playlist"');
  assert.equal(message("Cast to Number failed for value \"{ a: 'b c' }\" at path \"plays\""), 'Cast to Number failed for value [redacted] at path "plays"');
  assert.equal(message("y".repeat(10) + " ".repeat(300)).length, 200);
});

test("account export includes the friend code, saved song lengths, hosted Jam rooms and open playlist invites", async () => {
  const query = (rows, seen) => ({ select: (fields) => { seen?.push(fields); return { lean: async () => rows }; }, lean: async () => rows });
  const jamQueries = [];
  const mail = [];
  const user = { _id: USER_ID, userData: "data", email: "qa@example.invalid", isVerified: true, password: "private" };
  let rejectMail = false;
  const route = loadServer("../src/app/api/account/export/route.js", {
    "@/utils/trustedOrigin": { isTrustedRequestOrigin: req => req.headers.get("origin") === "https://heykasa.test" },
    "@/utils/authErrors": authErrors,
    "@/utils/appUrl": { getAppLink: path => "https://heykasa.test" + path },
    "@/emails/AccountEmail": await import("../src/emails/AccountEmail.js"),
    "@/utils/mailSender": esm(async (...args) => {
      if (rejectMail) throw new Error("SMTP offline");
      mail.push(args);
    }),
    "next/server": { NextResponse: Response },
    "@/utils/sessionAuth": { getSessionUser: async () => user },
    "@/models/UserData": esm({ findById: () => query({ friendCode: "KASA-1234", favouriteDurations: { dQw4w9WgXcQ: 213 } }) }),
    "@/models/Playlist": esm({ find: (filter) => {
      if (!filter.pendingCollaborators) return query([]);
      const invited = [{ _id: "64b000000000000000000009", name: "Road trip", user: { userName: "Sam" },
        pendingCollaborators: [{ user: USER_ID, invitedAt: new Date(Date.now() - 1000) }] }];
      const chain = { select: () => chain, populate: () => chain, limit: () => chain, lean: async () => invited };
      return chain;
    } }),
    "@/models/Genre": esm({ find: () => query([]) }),
    "@/models/SongRequest": esm({ find: () => query([]) }),
    "@/models/JamRoom": esm({ find: (filter) => { jamQueries.push(filter); return query([
      { name: "Friday", persistent: true, savedQueue: [{ id: "dQw4w9WgXcQ" }], savedTrack: { id: "dQw4w9WgXcQ" }, startedAt: Date.UTC(2026, 11, 1), hostSeenAt: new Date(Date.UTC(2026, 11, 2)) },
    ]); } }),
    "@/utils/apiResponse": { apiSuccess: () => Response.json({ success: true }), apiError: (code) => Response.json({ code }, { status: 500 }), handleApiError: (error) => { throw error; } },
    "@/utils/rateLimit": { isRateLimited: async () => ({ limited: false }) },
    "@/utils/listeningInsights.mjs": { retainedListeningEvents: () => [] },
    "@/utils/playlistAccess.mjs": await import("../src/utils/playlistAccess.mjs"),
  });
  const body = await (await route.GET(new Request("https://heykasa.test/api/account/export", { headers: { "X-HeyKasa-Owner": "account:" + USER_ID } }))).json();
  assert.deepEqual(body.playlistInvites.map(({ playlistId, playlistName, ownerName }) => [playlistId, playlistName, ownerName]),
    [["64b000000000000000000009", "Road trip", "Sam"]]);
  assert.deepEqual(jamQueries, [{ hostId: USER_ID }], "Jam rooms keep account ids as strings");
  assert.equal(body.profile.friendCode, "KASA-1234");
  assert.deepEqual(body.profile.favouriteDurations, { dQw4w9WgXcQ: 213 });
  assert.deepEqual(body.jamRooms, [{
    name: "Friday", persistent: true, savedQueue: [{ id: "dQw4w9WgXcQ" }], savedTrack: { id: "dQw4w9WgXcQ" },
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z",
  }]);
  const post = async (origin = "https://heykasa.test") => (await route.POST(new Request("https://heykasa.test/api/account/export", {
    method: "POST", headers: { origin, "X-HeyKasa-Owner": "account:" + USER_ID }, body: JSON.stringify({ email: "elsewhere@example.invalid" }),
  }))).json();
  assert.equal((await post("https://other.test")).code, "FORBIDDEN");
  user._id = "64b000000000000000000008";
  assert.equal((await post()).code, "FORBIDDEN", "stale tab cannot email another session's export");
  user._id = USER_ID;
  user.isVerified = false;
  assert.equal((await post()).code, "FORBIDDEN");
  user.isVerified = true;
  assert.equal(mail.length, 0);
  assert.equal((await post()).success, true);
  assert.equal(mail[0][0], user.email);
  const file = JSON.parse(mail[0][3].toString());
  assert.equal(file.formatVersion, 2);
  assert.deepEqual(file.profile, body.profile);
  assert.equal(file.account.password, undefined);
  assert.match(mail[0][2], /settings#your-data/);
  rejectMail = true;
  assert.equal((await post()).code, "BAD_GATEWAY");
  rejectMail = false;
  assert.equal((await post()).success, true, "retry after transport recovery");
  user.imageUrl = "a".repeat(4 * 1024 * 1024);
  assert.equal((await post()).code, "PAYLOAD_TOO_LARGE");
  assert.equal(mail.length, 2);
});

test("Week on Kasa: one $inc upsert per account and song each week (catalog songs only in database mode), retried once on a parallel first insert", async () => {
  const weekPulse = await import("../src/utils/weekPulse.mjs");
  const videoIds = await import("../src/utils/youtubeVideoId.mjs");
  assert.equal(weekPulse.weekPulseExpiresAt(new Date("2026-12-15T13:00:00Z")).toISOString(), "2026-12-28T00:00:00.000Z");
  assert.equal(weekPulse.weekPulseExpiresAt(new Date("2026-12-20T23:59:00Z")).toISOString(), "2026-12-28T00:00:00.000Z");
  assert.equal(weekPulse.weekPulseExpiresAt(new Date("2026-12-21T00:00:00Z")).toISOString(), "2027-01-04T00:00:00.000Z");
  const calls = [];
  let duplicate = true;
  const markers = new Set();
  const listeners = { create: async (doc) => {
    const key = `${doc.weekKey}|${doc.id}|${doc.listener}`;
    if (markers.has(key)) throw Object.assign(new Error("E11000"), { code: 11000 });
    markers.add(key);
  } };
  let catalogOn = false;
  const catalogIds = new Set(["dQw4w9WgXcQ"]);
  const store = loadServer("../src/utils/weekPulseStore.mjs", {
    "node:crypto": crypto,
    "@/utils/dbconnect": esm(async () => {}),
    "@/models/WeekPulse": { __esModule: true, WeekPulseListener: listeners, default: { updateOne: async (...args) => {
      calls.push(args);
      if (duplicate) { duplicate = false; throw Object.assign(new Error("E11000"), { code: 11000 }); }
    } } },
    "@/utils/catalog.mjs": { catalogEnabled: () => catalogOn, getSongs: async (ids) => ids.filter((id) => catalogIds.has(id)).map((id) => ({ id })) },
    "@/utils/weekPulse.mjs": weekPulse, "@/utils/youtubeVideoId.mjs": videoIds,
  }, { NEXTAUTH_SECRET: "fixture-week-pulse-secret-0123456789" });
  await store.incrementWeekPulse("dQw4w9WgXcQ", USER_ID);
  assert.equal(calls.length, 2);
  const [[filter, update, options], [, , retryOptions]] = calls;
  assert.deepEqual(Object.keys(filter), ["weekKey", "id"]);
  assert.equal(filter.id, "dQw4w9WgXcQ");
  assert.deepEqual(update.$inc, { plays: 1 });
  assert.ok(update.$setOnInsert.expiresAt instanceof Date);
  assert.deepEqual([options, retryOptions], [{ upsert: true }, undefined]);
  await store.incrementWeekPulse("not a video", USER_ID);
  assert.equal(calls.length, 2);
  // The same account replaying a song (with fresh event ids) counts once a week; another account counts.
  for (let i = 0; i < 5; i += 1) await store.incrementWeekPulse("dQw4w9WgXcQ", USER_ID);
  assert.equal(calls.length, 2, "repeat plays by one account are not counted again");
  assert.ok([...markers].every((key) => !key.includes(USER_ID)), "markers never store the raw account id");
  await store.incrementWeekPulse("dQw4w9WgXcQ", "fedcba9876543210fedcba98");
  assert.equal(calls.length, 3);
  await store.incrementWeekPulse("dQw4w9WgXcQ");
  assert.equal(calls.length, 3, "no account, no count");
  // Database catalog: ids that are not catalog songs never reach the chart (or create documents).
  catalogOn = true;
  await store.incrementWeekPulse("zzzzzzzzzzz", USER_ID);
  assert.equal(calls.length, 3);
  assert.equal(markers.size, 2);
  catalogIds.add("zzzzzzzzzzz");
  await store.incrementWeekPulse("zzzzzzzzzzz", USER_ID);
  assert.equal(calls.length, 4);
  catalogOn = false;
  await store.incrementWeekPulse("yyyyyyyyyyy", USER_ID);
  assert.equal(calls.length, 5, "YouTube mode keeps only the once-per-account rule");
  assert.deepEqual(weekPulse.publicPulseTracks([{ id: "dQw4w9WgXcQ", plays: 2 }, { id: "aaaaaaaaaaa", plays: 9 }]), [{ id: "aaaaaaaaaaa" }, { id: "dQw4w9WgXcQ" }]);
});

// The real UpdatesBell in Chromium with fixture HTTP. Skipped where Playwright/esbuild or Chromium are missing
// (the CI "check" job installs neither); run locally with node --test scripts/check-audit-fixes.mjs.
async function bellPage() {
  let chromium, esbuild;
  try { ({ chromium } = await import("playwright")); esbuild = await import("esbuild"); } catch { return null; }
  const { existsSync } = await import("node:fs");
  if (!existsSync(chromium.executablePath())) return null;
  const { fileURLToPath } = await import("node:url");
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const stubs = {
    "next/link": "export default ({ href, ...props }) => require('react').createElement('a', { ...props, href });",
    "react-redux": "const store = { getState: () => ({ settings: {} }) }; const dispatch = () => {}; export const useDispatch = () => dispatch; export const useStore = () => store;",
    "react-hot-toast": "const toast = (m) => window.qaToasts.push(String(m)); toast.success = toast; toast.error = toast; export default toast;",
    "lucide-react": "export const Bell = () => null; export const X = () => null;",
    "@/hooks/useAccountScope": "export default () => ({ key: 'A', owner: 'A', status: 'authenticated', isCurrent: () => true, isCurrentView: () => true });",
    "@/services/http": "export const requestJson = (url, options = {}) => new Promise((resolve) => window.qaRequests.push({ url, method: options.method || 'GET', resolve }));",
    "@/redux/features/playerSlice": "export const startYoutubePlayback = (payload) => ({ type: 'qa', payload });",
  };
  const built = await esbuild.build({
    stdin: { contents: "import { createElement } from 'react'; import { createRoot } from 'react-dom/client'; import Bell from '@/components/UpdatesBell'; createRoot(document.getElementById('root')).render(createElement(Bell));", resolveDir: src, loader: "js" },
    bundle: true, write: false, format: "iife", jsx: "automatic", loader: { ".js": "jsx" }, define: { "process.env.NODE_ENV": '"development"' }, logLevel: "silent",
    plugins: [{ name: "qa", setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => args.path in stubs ? { path: args.path, namespace: "stub" } : args.path.startsWith("@/") ? build.resolve("./" + args.path.slice(2), { resolveDir: src, kind: args.kind }) : undefined);
      build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: src }));
    } }],
  });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error("UpdatesBell page error:", error.message));
  await page.setContent("<!doctype html><div id='root'></div>");
  await page.evaluate(() => { window.qaToasts = []; window.qaRequests = []; });
  await page.addScriptTag({ content: built.outputFiles[0].text });
  return { browser, page };
}
const inviteItem = (n) => ({ id: `invite:64b00000000000000000000${n}:1`, type: "invite", title: "Playlist invite", body: `Invite ${n}`, unread: false, href: "", invite: { playlistId: `64b00000000000000000000${n}`, playlistName: `List ${n}` } });

test("answering an invite keeps keyboard focus in the panel and a load already in flight cannot bring it back", async (t) => {
  const qa = await bellPage();
  if (!qa) return t.skip("Playwright, esbuild or Chromium not available");
  const { browser, page } = qa;
  try {
    // Answers the oldest open request with that method.
    const answer = async (method, value) => {
      await page.waitForFunction((method) => window.qaRequests.some((entry) => entry.method === method), method);
      await page.evaluate(({ method, value }) => {
        const index = window.qaRequests.findIndex((entry) => entry.method === method);
        window.qaRequests.splice(index, 1)[0].resolve(value);
      }, { method, value });
    };
    await answer("GET", { items: [inviteItem(1), inviteItem(2), inviteItem(3)] });
    await page.getByRole("button", { name: "Open notifications" }).click();
    // Decline the middle invite: focus moves to the next row's first button.
    await page.getByRole("button", { name: "Decline invite to List 2" }).focus();
    await page.keyboard.press("Enter");
    await answer("PATCH", { success: true });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Accept invite to List 3", null, { timeout: 2000 });
    // Last row: focus moves to the previous row.
    await page.getByRole("button", { name: "Accept invite to List 3" }).press("Enter");
    await answer("PATCH", { success: true, data: { playlist: null } });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Accept invite to List 1", null, { timeout: 2000 });
    // A refresh starts, then the last invite is declined before the refresh answers with it.
    await page.evaluate(() => window.dispatchEvent(new Event("heykasa:follows-changed")));
    assert.deepEqual(await page.evaluate(() => window.qaRequests.map(({ method, url }) => `${method} ${url}`)), ["GET /api/notifications"], "a refresh is in flight");
    await page.getByRole("button", { name: "Decline invite to List 1" }).press("Enter");
    await answer("PATCH", { success: true });
    await page.waitForFunction(() => document.activeElement?.id === "updates-title", null, { timeout: 2000 });
    await answer("GET", { items: [inviteItem(1)] });
    await page.waitForTimeout(100);
    assert.equal(await page.getByRole("button", { name: "Decline invite to List 1" }).count(), 0, "the answered invite stays gone");
    assert.deepEqual(await page.evaluate(() => window.qaToasts), ["Invite to “List 2” declined.", "You joined “List 3”. It’s in your library now.", "Invite to “List 1” declined."]);
  } finally {
    await browser.close();
  }
});

// Week on Kasa markers: keyed with the server secret (not linkable by hashing known account ids),
// skipped without a secret, and deletable for the current and previous week.
async function weekPulseStoreWith(env, listeners) {
  return loadServer("../src/utils/weekPulseStore.mjs", {
    "node:crypto": crypto,
    "@/utils/dbconnect": esm(async () => {}),
    "@/models/WeekPulse": { __esModule: true, WeekPulseListener: listeners, default: { updateOne: async () => {} } },
    "@/utils/catalog.mjs": { catalogEnabled: () => false, getSongs: async () => [] },
    "@/utils/weekPulse.mjs": await import("../src/utils/weekPulse.mjs"),
    "@/utils/youtubeVideoId.mjs": await import("../src/utils/youtubeVideoId.mjs"),
  }, env);
}

test("Week on Kasa markers are an HMAC keyed by NEXTAUTH_SECRET (JWT_SECRET fallback), never a plain hash", async () => {
  const { utcWeekKey } = await import("../src/utils/weekPulse.mjs");
  const created = [];
  const listeners = { create: async (doc) => { created.push(doc); } };
  const weekKey = utcWeekKey();
  const hmac = (secret) => crypto.createHmac("sha256", secret).update(`heykasa:week-pulse:v2:${weekKey}:${USER_ID}`).digest("hex");
  const plain = crypto.createHash("sha256").update(`heykasa:week-pulse:v1:${weekKey}:${USER_ID}`).digest("hex");
  await (await weekPulseStoreWith({ NEXTAUTH_SECRET: "nextauth-secret-0123456789abcdef", JWT_SECRET: "jwt-secret-0123456789abcdef" }, listeners))
    .incrementWeekPulse("dQw4w9WgXcQ", USER_ID);
  await (await weekPulseStoreWith({ JWT_SECRET: "jwt-secret-0123456789abcdef" }, listeners)).incrementWeekPulse("dQw4w9WgXcQ", USER_ID);
  assert.deepEqual(created.map((doc) => doc.listener), [hmac("nextauth-secret-0123456789abcdef"), hmac("jwt-secret-0123456789abcdef")]);
  assert.ok(created.every((doc) => doc.listener !== plain), "a plain sha256 of week + account id is linkable");
});

test("Week on Kasa without NEXTAUTH_SECRET or JWT_SECRET stores no marker, counts nothing and warns once", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  let created = 0;
  const store = await weekPulseStoreWith({}, { create: async () => { created += 1; } });
  await store.incrementWeekPulse("dQw4w9WgXcQ", USER_ID);
  await store.incrementWeekPulse("aaaaaaaaaaa", USER_ID);
  assert.equal(created, 0);
  assert.equal(warn.mock.callCount(), 1);
});

test("Week on Kasa markers of an account are deleted for this and last UTC week, inside the caller's session", async () => {
  const { utcWeekKey } = await import("../src/utils/weekPulse.mjs");
  const secret = "nextauth-secret-0123456789abcdef";
  const deletes = [];
  const store = await weekPulseStoreWith({ NEXTAUTH_SECRET: secret }, { deleteMany: async (...args) => { deletes.push(args); } });
  const now = new Date("2026-12-15T10:00:00Z"); // 2026-W51
  const session = { id: "txn" };
  await store.deleteWeekPulseMarkers(USER_ID, { session, now });
  const [[filter, options]] = deletes;
  assert.equal(options.session, session);
  const pairs = filter.$or.map(({ weekKey, listener }) => `${weekKey}|${listener}`);
  for (const weekKey of [utcWeekKey(now), "2026-W50"]) {
    assert.ok(pairs.includes(`${weekKey}|${store.weekPulseListener(weekKey, USER_ID)}`), `${weekKey} HMAC marker`);
    const legacy = crypto.createHash("sha256").update(`heykasa:week-pulse:v1:${weekKey}:${USER_ID}`).digest("hex");
    assert.ok(pairs.includes(`${weekKey}|${legacy}`), `${weekKey} pre-HMAC marker`);
  }
  assert.equal(pairs.length, 4);
  assert.notEqual(store.weekPulseListener("2026-W51", USER_ID), store.weekPulseListener("2026-W51", "fedcba9876543210fedcba98"));
});

test("turning listening insights off deletes the account's Week on Kasa markers; other settings do not", async () => {
  const deleted = [];
  const route = loadServer("../src/app/api/settings/route.js", {
    "@/utils/trustedOrigin": { isTrustedRequestOrigin: () => true },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/models/UserData": esm({ findByIdAndUpdate: () => ({ select: () => ({ lean: async () => ({ settings: {} }) }) }) }),
    "@/utils/rateLimit": { isRateLimited: async () => ({ limited: false }) },
    "@/utils/apiResponse": { ApiRouteError: Error, apiError: (code) => Response.json({ code }, { status: 400 }), handleApiError: (error) => { throw error; }, readRequestJson: (request) => request.json() },
    "@/utils/userAccount": { getAuthenticatedAccount: async () => ({ user: { _id: USER_ID }, userData: { _id: "ud" }, email: "a@b.test" }) },
    "@/utils/settingsMigration.mjs": await import("../src/utils/settingsMigration.mjs"),
    "@/utils/userSettingsValidation.mjs": await import("../src/utils/userSettingsValidation.mjs"),
    "@/utils/weekPulseStore.mjs": { deleteWeekPulseMarkers: async (userId) => { deleted.push(userId); } },
  });
  const put = (settings) => route.PUT(new Request("https://heykasa.test/api/settings", { method: "PUT", body: JSON.stringify({ settings }) }));
  assert.equal((await put({ listeningInsights: true })).status, 200);
  assert.equal((await put({ dataSaver: true })).status, 200);
  assert.deepEqual(deleted, []);
  assert.equal((await put({ listeningInsights: false })).status, 200);
  assert.deepEqual(deleted, [USER_ID]);
});

test("account deletion removes Week on Kasa markers and declined playlist invites inside its transaction", () => {
  const route = readSource(new URL("../src/app/api/deleteAccount/route.js", import.meta.url), "utf8");
  const transaction = route.slice(route.indexOf("User.db.transaction("), route.indexOf("await User.deleteOne("));
  assert.match(transaction, /await deleteWeekPulseMarkers\(String\(user\._id\), \{ session \}\);/);
  assert.match(transaction, /Playlist\.collection\.updateMany\(\{ "declinedInvites\.user": current\._id \}, \{ \$pull: \{ declinedInvites: \{ user: current\._id \} \} \}, \{ session \}\)/);
});
