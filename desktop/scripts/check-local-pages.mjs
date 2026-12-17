import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { bundledPageResponse, installLocalPages, localPageUrl } from "../src/localPages.mjs";

test("bundled handler returns only the packaged HTML with embedding and cache restrictions", async () => {
  for (const name of ["offline.html", "miniPlayer.html"]) {
    const response = await bundledPageResponse({ url: localPageUrl(name), method: "GET" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
    assert.equal(await response.text(), fs.readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8"));
  }
});

test("bundled handler never exposes arbitrary paths, credentials or alternate origins", async () => {
  for (const url of [
    "heykasa-ui://bundled/package.json", "heykasa-ui://bundled/main.mjs",
    "heykasa-ui://bundled/%2e%2e/main.mjs", "heykasa-ui://bundled/%2Foffline.html",
    "heykasa-ui://other/offline.html", "https://bundled/offline.html",
    "heykasa-ui://user@bundled/offline.html", "heykasa-ui://bundled:123/offline.html",
    "heykasa-ui://bundled/offline.html?file=main.mjs", "heykasa-ui://bundled/offline.html#other",
  ]) assert.equal((await bundledPageResponse({ url, method: "GET" })).status, 404, url);
  assert.equal((await bundledPageResponse({ url: localPageUrl("offline.html"), method: "POST" })).status, 405);
  assert.throws(() => localPageUrl("../package.json"), /Unknown/);
});

test("each Electron session registers its local handler once", () => {
  const calls = [];
  const a = { protocol: { handle: (...args) => calls.push(args) } };
  const b = { protocol: { handle: (...args) => calls.push(args) } };
  installLocalPages(a); installLocalPages(a); installLocalPages(b);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1], bundledPageResponse);
});

test("failed offline recovery cannot recursively navigate or race another recovery", async () => {
  const source = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
  const from = source.indexOf("async function showOfflineScreen(");
  const to = source.indexOf("async function loadApplication(", from);
  assert(from >= 0 && to > from);
  const offlineWindows = new WeakSet();
  let retriesScheduled = 0;
  const context = vm.createContext({ offlineWindows, offlineLoading: new WeakSet(), localPageUrl,
    scheduleOfflineRetry: () => { retriesScheduled++; }, logger: { error() {} } });
  vm.runInContext(source.slice(from, to), context);
  let calls = 0;
  let currentUrl = "https://heykasa.vercel.app/";
  const window = { isDestroyed: () => false, webContents: { getURL: () => currentUrl }, loadURL: async url => {
    assert.equal(url, localPageUrl("offline.html"));
    if (++calls > 2) throw new Error("unbounded navigation");
    await context.showOfflineScreen(window);
    throw new Error("local renderer failed");
  } };
  await Promise.all([context.showOfflineScreen(window), context.showOfflineScreen(window)]);
  assert.equal(calls, 1);
  offlineWindows.delete(window); // A later successful remote load resets the guard.
  await context.showOfflineScreen(window);
  assert.equal(calls, 2);
  assert.equal(retriesScheduled, 2, "Each offline screen arms an automatic retry");
  currentUrl = localPageUrl("offline.html");
  await context.showOfflineScreen(window);
  assert.equal(calls, 2, "An offline screen already on display is not reloaded");
  currentUrl = "https://heykasa.vercel.app/"; // A manual Retry that failed must not leave a blank window.
  await context.showOfflineScreen(window);
  assert.equal(calls, 3);
});

test("offline Retry loads the configured app URL, not the production address in offline.html", () => {
  const source = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
  const from = source.indexOf("function navigationUrl(");
  const to = source.indexOf("// While the offline screen is up", from);
  assert(from >= 0 && to > from);
  const loads = [], external = [];
  const context = vm.createContext({ localPageUrl, trustedOrigins: new Set(["https://heykasa.vercel.app", "http://127.0.0.1:3003"]),
    shouldAllowRendererNavigation: (url, origins, { isMainFrame }) => !isMainFrame || origins.has(new URL(url).origin),
    isSafeExternalUrl: url => url.startsWith("https://"), shell: { openExternal: url => external.push(url) },
    loadApplication: window => loads.push(window) });
  vm.runInContext(source.slice(from, to), context);
  let currentUrl = localPageUrl("offline.html");
  const listeners = {};
  const window = { isDestroyed: () => false, webContents: { getURL: () => currentUrl, setWindowOpenHandler() {}, on: (name, fn) => { listeners[name] = fn; } } };
  context.installNavigationGuards(window);
  const navigate = (url, isMainFrame = true) => {
    let prevented = false;
    listeners["will-navigate"]({ url, isMainFrame, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(navigate("https://heykasa.vercel.app"), true, "Retry is taken over");
  assert.deepEqual(loads, [window], "and loads the app through loadApplication (HEYKASA_DESKTOP_URL in dev)");
  currentUrl = "http://127.0.0.1:3003/";
  assert.equal(navigate("http://127.0.0.1:3003/library"), false, "normal in-app navigation is untouched");
  assert.equal(navigate("https://evil.example/"), true, "untrusted navigation is still blocked");
  assert.deepEqual(external, ["https://evil.example/"]);
  assert.equal(loads.length, 1);
});
