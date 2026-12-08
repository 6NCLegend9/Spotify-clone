import assert from "node:assert/strict";
import test from "node:test";
import { movesToProductionHost } from "../src/utils/appOrigin.mjs";
import { trustedAppOrigins } from "../src/utils/trustedOrigin.js";

test("browsers on the old address move to heykasa.vercel.app", () => {
  assert.equal(movesToProductionHost("haykasa.vercel.app", "Mozilla/5.0 Chrome/130"), true);
  assert.equal(movesToProductionHost("heykasa.vercel.app", "Mozilla/5.0 Chrome/130"), false);
});

test("apps installed before the rename stay on the old address", () => {
  for (const agent of ["Mozilla/5.0 HayKasa/1.1.0 Chrome/138 Electron/44.12.1 Safari/537.36", "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile HayKasaAndroid/1.2.0"]) {
    assert.equal(movesToProductionHost("haykasa.vercel.app", agent), false, agent);
  }
});

test("both addresses are trusted for requests in production", () => {
  assert.deepEqual([...trustedAppOrigins({ NODE_ENV: "production" })].sort(), ["https://haykasa.vercel.app", "https://heykasa.vercel.app"]);
});
