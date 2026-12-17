import assert from "node:assert/strict";
import test from "node:test";
import { movesToProductionHost } from "../src/utils/appOrigin.mjs";
import { isTrustedRequestOrigin, trustedAppOrigins } from "../src/utils/trustedOrigin.js";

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

test("a preview deployment trusts its own addresses, production does not", () => {
  const preview = trustedAppOrigins({ NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL_URL: "app-abc.vercel.app", VERCEL_BRANCH_URL: "app-git-x.vercel.app" });
  assert.ok(preview.has("https://app-abc.vercel.app") && preview.has("https://app-git-x.vercel.app"));
  const production = trustedAppOrigins({ NODE_ENV: "production", VERCEL_ENV: "production", VERCEL_URL: "app-abc.vercel.app" });
  assert.equal(production.has("https://app-abc.vercel.app"), false);
});

test("same-origin browser requests without an Origin header are trusted; cross-site ones are not", () => {
  const env = { NODE_ENV: "production" };
  const request = (headers) => ({ headers: new Headers(headers) });
  assert.equal(isTrustedRequestOrigin(request({ "sec-fetch-site": "same-origin" }), env), true);
  assert.equal(isTrustedRequestOrigin(request({ "sec-fetch-site": "cross-site" }), env), false);
  assert.equal(isTrustedRequestOrigin(request({}), env), false);
  assert.equal(isTrustedRequestOrigin(request({ origin: "https://evil.example", "sec-fetch-site": "same-origin" }), env), false);
  assert.equal(isTrustedRequestOrigin(request({ origin: "https://heykasa.vercel.app" }), env), true);
});
