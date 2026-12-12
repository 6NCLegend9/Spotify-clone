import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import ts from "typescript";
import SongRequest from "../src/models/SongRequest.js";
import * as catalogShape from "../src/utils/catalogShape.mjs";

const uri = process.env.HAYKASA_TEST_MONGO_URI;
assert.ok(uri, "Set HAYKASA_TEST_MONGO_URI explicitly to a disposable loopback MongoDB.");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname), "Song request regressions are restricted to loopback.");
let connection, Requests, trusted, limited, signedIn;
const userId = new mongoose.Types.ObjectId();

// The real route and Mongo model; only auth, origin, rate limit and HTTP wrappers are controlled.
function route() {
  const source = new URL("../src/app/api/catalog/request/route.js", import.meta.url);
  const status = { FORBIDDEN: 403, UNAUTHORIZED: 401, VALIDATION_ERROR: 400, RATE_LIMITED: 429 };
  const dependencies = {
    "@/models/SongRequest": { default: Requests },
    "@/utils/trustedOrigin": { isTrustedRequestOrigin: () => trusted },
    "@/utils/userAccount": { getAuthenticatedAccount: async () => { if (!signedIn) throw Object.assign(new Error("auth"), { code: "UNAUTHORIZED" }); return { user: { _id: userId } }; } },
    "@/utils/apiResponse": {
      apiSuccess: (data, init) => Response.json({ data }, init),
      apiError: (code) => Response.json({ error: code }, { status: status[code] || 500 }),
      handleApiError: (error) => Response.json({ error: error.code || "INTERNAL_ERROR" }, { status: status[error.code] || 500 }),
      readRequestJson: (request) => request.json(),
    },
    "@/utils/rateLimit": { isRateLimited: async () => ({ limited }) },
    "@/utils/catalogShape.mjs": catalogShape,
  };
  const output = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(source, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  new Function("require", "module", "exports", compiled)((name) => dependencies[name] || createRequire(source)(name), output, output.exports);
  return output.exports.POST;
}
const ask = (query) => route()(new Request("http://localhost/api/catalog/request", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }),
}));

before(async () => {
  connection = await mongoose.createConnection(uri, { dbName: `haykasa_song_requests_${randomUUID().replaceAll("-", "")}` }).asPromise();
  Requests = connection.model("SongRequestRegression", SongRequest.schema, "songRequests");
  await Requests.init();
});
beforeEach(async () => {
  [trusted, limited, signedIn] = [true, false, true];
  await Requests.deleteMany({});
});
after(async () => {
  await connection?.db.dropDatabase();
  await connection?.close();
});

test("a signed-in request is saved once per song, however it is typed", async () => {
  assert.equal((await ask("Daft Punk  One More Time")).status, 200);
  assert.equal((await ask("  daft punk one more TIME ")).status, 200);
  const saved = await Requests.find().lean();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].query, "Daft Punk One More Time");
  assert.equal(saved[0].status, "open");
  assert.equal(String(saved[0].user), String(userId));
});

test("requests need a trusted origin, an account, a sane query and stay under the daily limit", async () => {
  trusted = false;
  assert.equal((await ask("Song")).status, 403);
  trusted = true;
  signedIn = false;
  assert.equal((await ask("Song")).status, 401);
  signedIn = true;
  assert.equal((await ask("x")).status, 400);
  assert.equal((await ask("x".repeat(201))).status, 400);
  assert.equal((await ask(null)).status, 400);
  limited = true;
  assert.equal((await ask("Song")).status, 429);
  assert.equal(await Requests.countDocuments(), 0);
});
