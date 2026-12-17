import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCESS_REASONS, STATUS_CODES, accessReason, errorPageHref, reasonActions, safeReturnPath, statusPage,
} from "../src/utils/statusPages.mjs";

// The standard 4xx/5xx codes registered with IANA.
const EXPECTED = [
  400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418,
  421, 422, 423, 424, 425, 426, 428, 429, 431, 451,
  500, 501, 502, 503, 504, 505, 506, 507, 508, 510, 511,
];

test("every standard error code has a plain explanation", () => {
  assert.deepEqual(STATUS_CODES, EXPECTED);
  for (const code of EXPECTED) {
    const page = statusPage(code);
    assert.ok(page.name && page.title && page.message, `${code} has copy`);
    assert.ok(page.message.length <= 260, `${code} stays short`);
    for (const action of page.actions) assert.ok(action.retry || action.href?.startsWith("/"), `${code} links stay on site`);
  }
  for (const bad of [200, 302, 499, "404x", "__proto__", "constructor", null]) assert.equal(statusPage(bad), null);
});

test("access reasons map to 401 or 403 and never to unknown keys", () => {
  for (const [key, reason] of Object.entries(ACCESS_REASONS)) {
    assert.ok([401, 403].includes(reason.status), key);
    assert.ok(reason.title && reason.message && reason.actions.length, key);
  }
  assert.equal(accessReason("toString"), null);
  assert.equal(accessReason("nope"), null);
});

test("return paths stay on HeyKasa", () => {
  assert.equal(safeReturnPath("/library/playlist/abc?x=1"), "/library/playlist/abc?x=1");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/login?x", "/error/403", "/a\u0000b", 5]) {
    assert.equal(safeReturnPath(bad), "", String(bad));
  }
});

test("login and sign-up links bring people back", () => {
  const actions = reasonActions(accessReason("signed-out"), "/following");
  assert.deepEqual(actions.map((a) => a.href), ["/login?callbackUrl=%2Ffollowing", "/signup?callbackUrl=%2Ffollowing"]);
  assert.deepEqual(reasonActions(accessReason("signed-out"), "//evil.example").map((a) => a.href), ["/login", "/signup"]);
  assert.equal(errorPageHref(403, { reason: "private-playlist", from: "/library/playlist/1" }),
    "/error/403?reason=private-playlist&from=%2Flibrary%2Fplaylist%2F1");
  assert.equal(errorPageHref(404, { reason: "made-up", from: "https://evil.example" }), "/error/404");
});
