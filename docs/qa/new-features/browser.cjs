// The PR's new website screens on the real production build: Clear added tracks in the queue, Remote's place
// in the desktop and phone docks, the offline library with the real service worker, and phone layout.
// APIs and the YouTube IFrame API are synthetic; every external request is aborted. Remote needs a build with
// NEXT_PUBLIC_SUPABASE_URL/ANON_KEY set (placeholders, see ci.yml); /api/remote answers 401 so nothing connects.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../../..");
const output = path.join(root, "artifacts/new-features");
fs.mkdirSync(output, { recursive: true });
const origin = "http://127.0.0.1:3033";
const log = fs.createWriteStream(path.join(output, "server.log"));
const server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", "3033"], {
  cwd: root, env: { ...process.env, NEXTAUTH_URL: origin, NEXTAUTH_SECRET: "isolated-new-features-secret", JWT_SECRET: "isolated-new-features-secret" }, stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.pipe(log); server.stderr.pipe(log);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const OFFLINE_BANNER = "You’re offline. Your library is here to browse; songs need a connection to play."; // src/utils/offlineLibrary.mjs
const owner = "507f1f77bcf86cd799439013";
const tracks = Array.from({ length: 4 }, (_, index) => ({ id: `qa${String(index).padStart(9, "0")}`, title: `Blue song ${index + 1}`, channel: "Blue Artist", channelId: "UCabcdefghijklmnopqrstuv", duration: 200, thumbnail: "/icon-192x192.png" }));
const playlists = [{ _id: "507f1f77bcf86cd799439012", name: "Evening mix", songs: [], user: { _id: owner, userName: "QA" }, collaborators: [], visibility: "private" }];
// Same synthetic engine as docs/qa/android/player-browser.cjs, reduced to what these flows need.
const installSyntheticPlayer = () => {
  class SyntheticPlayer {
    constructor(elementId, options) {
      this.options = options; this.id = options.videoId; this.state = -1; this.position = 0; this.started = 0;
      this.frame = document.createElement("iframe"); this.frame.title = "Synthetic playback engine (no external media)";
      document.getElementById(elementId).replaceWith(this.frame);
      setTimeout(() => options.events.onReady?.({ target: this }), 0);
    }
    notify(state) { this.state = state; this.options.events.onStateChange?.({ target: this, data: state }); }
    playVideo() { if (this.state !== 1) { this.started = performance.now(); this.notify(1); } }
    pauseVideo() { this.position = this.getCurrentTime(); this.notify(2); }
    loadVideoById(value) { this.id = typeof value === "string" ? value : value.videoId; this.position = Number(value.startSeconds) || 0; this.state = -1; this.playVideo(); }
    cueVideoById(value) { this.id = typeof value === "string" ? value : value.videoId; this.position = Number(value.startSeconds) || 0; this.notify(5); }
    getVideoData() { return { video_id: this.id }; }
    getPlayerState() { return this.state; }
    getCurrentTime() { return this.position + (this.state === 1 ? (performance.now() - this.started) / 1000 : 0); }
    getDuration() { return 200; }
    seekTo(value) { this.position = value; this.started = performance.now(); }
    getIframe() { return this.frame; }
    mute() {} unMute() {} isMuted() { return false; } setVolume() {} loadModule() {} unloadModule() {} setOption() {}
    destroy() { this.frame.remove(); }
  }
  window.YT = { Player: SyntheticPlayer, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
  localStorage.setItem("toturialComplete", "true");
  localStorage.setItem("heykasa.media.presentation", "audio");
};
let browser, currentPage;
const results = [];
// Aborted external requests (thumbnails, the IFrame API script) log "Failed to load resource"; anything else fails the test.
const watch = (page, errors) => {
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(`console: ${message.text()}`); });
};
async function newDevice({ viewport, mobile = false, serviceWorkers = "block", state }) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers, reducedMotion: "reduce" });
  if (serviceWorkers === "block") await context.addInitScript(() => { delete Object.getPrototypeOf(navigator).serviceWorker; });
  await context.addInitScript(installSyntheticPlayer);
  await context.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || state.offline) return route.abort("internetdisconnected");
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const guest = !state.signedIn;
    if (url.pathname === "/api/auth/session") return json(guest ? {} : { user: { id: owner, name: "Feature QA", email: "qa@example.invalid" }, expires: "2099-01-01T00:00:00Z" });
    if (url.pathname === "/api/settings") return json({ authenticated: !guest, settings: { privateSession: false, explicitContent: true } });
    if (["/api/favourite", "/api/userPlaylists", "/api/remote", "/api/transitions"].includes(url.pathname) && guest) return json({ success: false, code: "UNAUTHORIZED" }, 401);
    if (url.pathname === "/api/remote") return json({ success: false, code: "UNAUTHORIZED" }, 401); // Remote shows, but never connects here.
    if (url.pathname === "/api/favourite") return json({ success: true, data: { favourites: tracks.map((track) => track.id), favouriteDurations: Object.fromEntries(tracks.map((track) => [track.id, 200])) } });
    if (url.pathname === "/api/userPlaylists") return json({ success: true, data: { playlists } });
    if (url.pathname === "/api/youtube-videos") return json({ tracks });
    if (url.pathname === "/api/media/resolve") return json({ enabled: false });
    if (url.pathname === "/api/youtube-search") return json({ results: url.searchParams.get("type") === "video" ? tracks : [], nextPageToken: "" });
    if (url.pathname === "/api/youtube-radio") return json({ results: [], source: "youtube-mix" });
    if (url.pathname === "/api/catalog/alternates") return json({ tracks: [], source: "off" });
    return json({ success: true, data: [] });
  });
  const page = await context.newPage(); currentPage = page;
  return { context, page };
}
const noOverflow = async (page, where) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${where}: no horizontal overflow`);
const playFromSearch = async (page) => {
  await page.goto(origin + "/search/Blue?type=video", { waitUntil: "domcontentloaded" });
  await page.locator("[data-search-track]").first().getByRole("button", { name: "Play Blue song 1", exact: true }).click();
  await page.locator("[data-testid='player-dock']").getByRole("button", { name: "Expand player: Blue song 1", exact: true }).waitFor();
};
const openRemote = async (page, dock, viewport) => {
  const button = dock.getByRole("button", { name: "Your devices", exact: true }).filter({ visible: true }).first();
  const box = await button.boundingBox();
  assert(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, `Remote is a reachable 44px target in the ${viewport.width}px dock: ${JSON.stringify(box)}`);
  await button.click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Your devices", exact: true }) });
  await dialog.getByText(/^Open HeyKasa on another phone, computer or browser/).waitFor();
  const panel = await dialog.boundingBox();
  assert(panel && panel.x >= 0 && panel.x + panel.width <= viewport.width + 1, "The device list fits the viewport");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
};

(async () => {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    if (server.exitCode !== null) throw new Error(`Production server exited ${server.exitCode}`);
    try { ready = (await fetch(origin, { signal: AbortSignal.timeout(1000) })).ok; } catch {}
    if (!ready) await pause(1000);
  }
  assert(ready, "Production server starts");
  browser = await chromium.launch({ headless: true, ...(process.env.HAYKASA_BROWSER_EXECUTABLE ? { executablePath: process.env.HAYKASA_BROWSER_EXECUTABLE } : {}) });

  { // Desktop: Remote in the dock, and Clear added tracks (it threw a ReferenceError before 0b56fab).
    const state = { signedIn: true, offline: false }, errors = [], viewport = { width: 1440, height: 1000 };
    const { context, page } = await newDevice({ viewport, state });
    watch(page, errors);
    await playFromSearch(page);
    const dock = page.locator("[data-testid='player-dock']");
    await openRemote(page, dock, viewport);
    await page.locator("[data-search-track]").nth(2).getByRole("button", { name: "Queue options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add to queue", exact: true }).click();
    await dock.getByRole("button", { name: "Queue", exact: true }).filter({ visible: true }).click();
    const queue = page.getByRole("dialog", { name: "Queue", exact: true });
    await queue.getByText(/· 1 added by you$/).waitFor();
    await queue.getByRole("button", { name: "Clear added tracks", exact: true }).click();
    await queue.getByText("Added tracks cleared. Undo is available.", { exact: true }).waitFor();
    await queue.getByText(/added by you/).waitFor({ state: "detached" });
    assert.equal(await queue.getByRole("button", { name: "Clear added tracks", exact: true }).isDisabled(), true, "Nothing left to clear");
    await page.getByRole("button", { name: "Close queue", exact: true }).click();
    await noOverflow(page, "desktop search with player");
    assert.deepEqual(errors, [], "Desktop flows raise no page or console errors");
    results.push({ flow: "desktop", passed: true, coverage: ["Remote in the desktop dock, device list empty state", "Add to queue then Clear added tracks without errors"] });
    await context.close();
  }

  { // Phone 390x844: Remote in the bottom dock, tab bar in reach, the new screens fit.
    const state = { signedIn: true, offline: false }, errors = [], viewport = { width: 390, height: 844 };
    const { context, page } = await newDevice({ viewport, mobile: true, state });
    watch(page, errors);
    await playFromSearch(page);
    const dock = page.locator("[data-testid='player-dock']");
    await openRemote(page, dock, viewport);
    const tabbar = await page.locator(".app-tabbar").boundingBox();
    const dockBox = await dock.boundingBox();
    assert(tabbar && tabbar.y + tabbar.height <= viewport.height + 1 && dockBox.y + dockBox.height <= tabbar.y + 1, "The dock sits above the phone tab bar");
    await noOverflow(page, "phone search with player");
    for (const [route, heading] of [["/library/files", "Your files"], ["/library/liked", null], ["/library", null], ["/search", null]]) {
      await page.goto(origin + route, { waitUntil: "domcontentloaded" });
      if (heading) await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      await page.locator(".app-tabbar").waitFor();
      await pause(800); // let lazy rails and images settle before measuring

      await noOverflow(page, `phone ${route}`);
      await page.screenshot({ path: path.join(output, `phone${route.replaceAll("/", "-")}.png`) });
    }
    assert.deepEqual(errors, [], "Phone flows raise no page or console errors");
    results.push({ flow: "phone", passed: true, coverage: ["Remote in the phone dock (44px, inside 390px)", "dock above tab bar", "no overflow on search, Your files, Liked, Library, Browse"] });
    await context.close();
  }

  { // Offline library with the real service worker: browse cached liked songs and playlists, banner, sign-out clears.
    const state = { signedIn: true, offline: false }, errors = [], viewport = { width: 1280, height: 900 };
    const { context, page } = await newDevice({ viewport, serviceWorkers: "allow", state });
    watch(page, errors);
    await page.goto(origin + "/library/liked", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 });
    await page.reload({ waitUntil: "domcontentloaded" }); // Now the worker answers and caches the library.
    const rows = page.locator(".playlist-track-row");
    await rows.filter({ hasText: "Blue song 1" }).first().waitFor().catch(async (error) => {
      // Say what the worker-controlled page showed, so a CI failure names its cause.
      const seen = await page.evaluate(async () => ({
        controller: Boolean(navigator.serviceWorker?.controller),
        caches: await Promise.all((await caches.keys()).map(async (name) => [name, (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname).slice(0, 12)])),
        text: (document.querySelector("main")?.innerText || document.body.innerText || "").replace(/\s+/g, " ").slice(0, 600),
      })).catch((reason) => ({ unavailable: String(reason) }));
      console.error("[offline] liked page did not list songs:", JSON.stringify({ seen, errors: errors.slice(-5) }, null, 2));
      throw error;
    });
    await page.locator("#app-sidebar").getByText("Evening mix", { exact: true }).waitFor();
    const cached = () => page.evaluate(async () => {
      const cache = await caches.open("library-api");
      return (await cache.keys()).map((request) => new URL(request.url).pathname);
    });
    for (let i = 0; i < 40 && !(await cached()).includes("/api/favourite"); i++) await pause(250);
    assert((await cached()).includes("/api/favourite"), "Liked songs are in the offline cache");
    state.offline = true; await context.setOffline(true);
    // A polite status (not an alert); the region stays mounted, so "detached" below means the text left it.
    const banner = page.getByRole("status").filter({ hasText: OFFLINE_BANNER });
    await banner.waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await rows.filter({ hasText: "Blue song 1" }).first().waitFor();
    assert.equal(await rows.count(), tracks.length, "Every liked song is listed offline");
    await page.locator("#app-sidebar").getByText("Evening mix", { exact: true }).waitFor();
    await banner.waitFor();
    await page.screenshot({ path: path.join(output, "offline-liked.png") });
    state.offline = false; await context.setOffline(false);
    await banner.waitFor({ state: "detached" });
    state.signedIn = false;
    await page.reload({ waitUntil: "domcontentloaded" });
    const leftovers = () => cached().then((paths) => paths.filter((pathname) => /^\/api\/(?:favourite|userPlaylists)/.test(pathname)));
    for (let i = 0; i < 60 && (await leftovers()).length; i++) await pause(250);
    assert.deepEqual(await leftovers(), [], "Signing out clears the cached liked songs and playlists");
    assert.equal(await page.evaluate(async () => (await (await caches.open("library-songs")).keys()).length), 0, "Song details are cleared on sign-out");
    // Offline errors are expected while offline (failed fetches); only uncaught exceptions count here.
    assert.deepEqual(errors.filter((error) => error.startsWith("pageerror")), [], "Offline flow raises no uncaught exceptions");
    results.push({ flow: "offline", passed: true, coverage: ["service worker caches the library", "liked songs and playlists render offline after reload", "offline banner shows and clears", "signing out clears library caches"] });
    await context.close();
  }
  fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
})().catch(async (error) => { await currentPage?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {}); console.error(error); process.exitCode = 1; })
  .finally(async () => { await browser?.close(); server.kill("SIGTERM"); log.end(); });
