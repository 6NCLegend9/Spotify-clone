// Production UI, isolated synthetic APIs; external provider requests are blocked.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../../..");
const output = path.join(root, "artifacts/search");
fs.mkdirSync(output, { recursive: true });
const origin = "http://127.0.0.1:3017";
const log = fs.createWriteStream(path.join(output, "server.log"));
const server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", "3017"], {
  cwd: root, env: { ...process.env, NEXTAUTH_URL: origin, NEXTAUTH_SECRET: "isolated-search-secret", JWT_SECRET: "isolated-search-secret" }, stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.pipe(log); server.stderr.pipe(log);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const channelId = "UCabcdefghijklmnopqrstuv";
const artist = { id: channelId, title: "Blue Artist", thumbnail: "/icon-192x192.png" };
const tracks = Array.from({ length: 8 }, (_, index) => ({ id: `qa${String(index).padStart(9, "0")}`, title: `Blue song ${index + 1}`, channel: artist.title, channelId, duration: 180 + index, thumbnail: "/icon-192x192.png" }));
const playlist = { id: "PLabcdefghijklmnopqrstuv", title: "Blue essentials", channel: artist.title, thumbnail: "/icon-192x192.png" };
// CATALOG_SOURCE=database answers in the same contracts: artist IDs are MusicBrainz IDs, playlists are list slugs.
const mbid = "00000000-0000-4000-8000-0000000000a1";
const catalogArtist = { id: mbid, title: "Catalog Choir", channel: "Catalog Choir", channelId: mbid, thumbnail: "/icon-192x192.png" };
const catalogTracks = [1, 2].map(n => ({ id: `qc${String(n).padStart(9, "0")}`, title: `Catalog hymn ${n}`, channel: catalogArtist.title, channelId: mbid, artists: [{ name: catalogArtist.title, channelId: mbid }], duration: 200 + n, thumbnail: "/icon-192x192.png" }));
const catalogList = { id: "genre:choral", title: "Choral", channel: "", thumbnail: "/icon-192x192.png" };
const catalogEmpty = ["Catalog missing song", "Catalog request limit"];
const requestSent = "Requested. We look for new songs every night, so check back in a day or two.";
const requestLimit = "You have requested a lot of songs today. Try again tomorrow.";
const playlistSearch = query => `/search/${encodeURIComponent(query)}?type=playlist`;
let browser, currentPage;
const results = [];
(async () => {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`Production server exited ${server.exitCode}`);
    try { if ((await fetch(origin, { signal: AbortSignal.timeout(1000) })).ok) { ready = true; break; } } catch {}
    await pause(1000);
  }
  assert(ready, "Production server starts");
  browser = await chromium.launch({ headless: true });
  for (const [device, viewport] of Object.entries({ desktop: { width: 1440, height: 1000 }, mobile: { width: 390, height: 844 } })) {
    const context = await browser.newContext({ viewport, isMobile: device === "mobile", hasTouch: device === "mobile", serviceWorkers: "block", reducedMotion: "reduce" });
    await context.addInitScript(() => {
      delete Object.getPrototypeOf(navigator).serviceWorker;
      localStorage.setItem("toturialComplete", "true");
      localStorage.setItem("heykasa.media.presentation", "audio");
    });
    const page = await context.newPage(); currentPage = page;
    const errors = [], writes = [], searchRequests = [];
    let recents = ["Blue evening", "Blue sunrise"], favourites = [], failSearch = false, signedIn = true;
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      let body = { success: true, data: [] };
      if (url.pathname === "/api/auth/session") body = signedIn ? { user: { id: "507f1f77bcf86cd799439013", name: "Search QA", email: "qa@example.invalid" }, expires: "2099-01-01T00:00:00Z" } : {};
      if (url.pathname === "/api/settings") body = { authenticated: signedIn, settings: { privateSession: false, explicitContent: true } };
      if (url.pathname === "/api/catalog/request") {
        const payload = request.postDataJSON();
        writes.push({ endpoint: "song-request", method: request.method(), payload });
        if (payload.query === "Catalog request limit") return route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ success: false, code: "RATE_LIMITED", title: "Please slow down", message: requestLimit, data: null }) });
        body = { success: true, data: { requested: true }, message: "Song requested" };
      }
      if (url.pathname === "/api/userPlaylists") body = { success: true, data: { playlists: [] } };
      if (url.pathname === "/api/followedArtists") body = { success: true, data: [], artists: [] };
      if (url.pathname === "/api/media/resolve") body = { enabled: false };
      if (url.pathname === "/api/youtube-videos") body = { tracks };
      if (url.pathname === "/api/searches") {
        if (request.method() === "POST") writes.push({ endpoint: "search-history", payload: request.postDataJSON() });
        if (request.method() === "DELETE") {
          const payload = request.postDataJSON(); writes.push({ endpoint: "searches", payload });
          recents = recents.filter(term => term !== payload.term);
        }
        body = { success: true, data: recents };
      }
      if (url.pathname === "/api/favourite") {
        if (request.method() === "POST") {
          const payload = request.postDataJSON(); writes.push({ endpoint: "favourite", payload });
          favourites = [tracks[0].id];
        }
        body = { success: true, data: { favourites } };
      }
      if (url.pathname === "/api/youtube-search") {
        searchRequests.push(Object.fromEntries(url.searchParams));
        if (failSearch) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Synthetic search outage" }) });
        const type = url.searchParams.get("type"), empty = url.searchParams.get("q") === "No synthetic matches";
        body = { results: empty ? [] : type === "channel" ? [artist] : type === "playlist" ? [playlist] : url.searchParams.has("pageToken") ? [tracks[5], tracks[6], tracks[7]] : tracks.slice(0, 6), nextPageToken: empty || type !== "video" || url.searchParams.has("pageToken") ? "" : "synthetic-page-2" };
        const query = url.searchParams.get("q") || "";
        if (query.startsWith("Catalog")) body = { results: catalogEmpty.includes(query) ? [] : type === "channel" ? [catalogArtist] : type === "playlist" ? [catalogList] : catalogTracks, source: "catalog", nextPageToken: "" };
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    });
    if (device === "desktop") {
      await page.goto(origin + "/library/liked", { waitUntil: "domcontentloaded" });
      const emptyInput = page.getByRole("combobox", { name: "Search songs, artists, playlists, and genres", exact: true });
      await emptyInput.click();
      await pause(600); // More than the 350ms navigation debounce.
      assert.equal(new URL(page.url()).pathname, "/library/liked", "Focusing empty search does not navigate away");
      await emptyInput.press("Escape");
    }
    if (device === "mobile") {
      await page.goto(origin, { waitUntil: "domcontentloaded" });
      await page.locator(".app-tabbar a[href='/search']").waitFor();
      await page.evaluate(() => {
        window.addEventListener("heykasa:open-search", () => {
          window.mobileSearchFocus = {
            path: location.pathname,
            focused: document.activeElement === document.querySelector("input[role='combobox']"),
            activeGesture: navigator.userActivation?.isActive === true,
          };
        }, { once: true });
      });
      await page.locator(".app-tabbar a[href='/search']").tap();
      await page.waitForURL(url => url.pathname === "/search");
      assert.deepEqual(await page.evaluate(() => window.mobileSearchFocus), { path: "/", focused: true, activeGesture: true }, "Home search focuses during the original tap before navigation");
      const mobileInput = page.getByRole("combobox", { name: "Search songs, artists, playlists, and genres", exact: true });
      await page.waitForFunction(() => document.activeElement === document.querySelector("input[role='combobox']"));
      assert.equal(await mobileInput.getAttribute("aria-expanded"), "true", "Search tab focuses input after leaving hidden Home navbar");
      assert.equal(await mobileInput.evaluate(input => getComputedStyle(input).fontSize), "16px", "Mobile input avoids Safari focus zoom threshold");
      assert.equal(await page.locator("[data-search-opening]").count(), 0, "Temporary Home navbar reveal is removed after navigation");
      const nativeNavigation = await page.evaluate(() => {
        window.mobileNavigationDocument = crypto.randomUUID();
        return {
          token: window.mobileNavigationDocument,
          handled: !window.dispatchEvent(new Event("haykasa:navigate-home", { cancelable: true })),
        };
      });
      assert.equal(nativeNavigation.handled, true, "The app handles native route Back through its client router");
      await page.waitForURL(url => url.pathname === "/");
      assert.equal(await page.evaluate(() => window.mobileNavigationDocument), nativeNavigation.token, "Native route Back preserves the current document");
      await page.waitForFunction(() => document.querySelector("input[role='combobox']").getAttribute("aria-expanded") === "false");
      await page.locator(".app-tabbar a[href='/search']").tap();
      await page.waitForURL(url => url.pathname === "/search");
      await page.getByRole("button", { name: "Close search suggestions", exact: true }).click();
      await page.locator(".app-tabbar a[href='/']").tap();
      await page.waitForURL(url => url.pathname === "/");
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".app-navbar")).display === "none");
      // Home intentionally hides the navbar, so it has no accessible combobox.
      assert.equal(await page.locator("input[role='combobox']").getAttribute("aria-expanded"), "false", "Returning Home keeps closed search collapsed");
      await page.locator(".app-tabbar a[href='/search']").tap();
      await page.waitForURL(url => url.pathname === "/search");
      await page.getByRole("button", { name: "Close search suggestions", exact: true }).click();
    } else {
      await page.goto(origin + "/search", { waitUntil: "domcontentloaded" });
    }
    const recent = page.getByRole("region", { name: "Recent searches", exact: true });
    await recent.getByRole("link", { name: /Blue evening/ }).waitFor();
    await recent.getByRole("button", { name: "Remove recent search Blue evening", exact: true }).click();
    await recent.getByRole("link", { name: /Blue evening/ }).waitFor({ state: "detached" });
    assert(writes.some(write => write.endpoint === "searches" && write.payload.term === "Blue evening"), "Recent removal reaches DELETE API");
    // Tiles search playlists by a catalog list name ("Top songs", MusicBrainz genres, decades) that YouTube also understands.
    const tileLinks = name => page.getByRole("region", { name, exact: true }).locator("a").evaluateAll(links => links.map(link => link.getAttribute("href")));
    assert.deepEqual(await tileLinks("Browse all"), ["top songs", "hip hop", "r&b", "pop", "afrobeats", "amapiano", "latin", "electronic", "rock", "k-pop", "jazz", "country", "chillout", "dance", "ambient", "1990s"].map(playlistSearch), "Browse tiles open catalog list names");
    assert.deepEqual(await tileLinks("Popular playlists"), ["top songs", "hip hop", "new releases", "r&b"].map(playlistSearch), "Popular playlists open catalog list names");
    await page.goto(origin + "/search/Blue", { waitUntil: "domcontentloaded" });
    const result = page.getByRole("region", { name: "Search results for Blue", exact: true });
    await result.getByRole("link", { name: "View playlist Blue essentials", exact: true }).waitFor();
    assert.equal(await result.locator("[data-search-track]").count(), 4, "All previews four songs");
    assert.equal(await result.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
    assert((await result.getByRole("link", { name: "Blue Artist Artist", exact: true }).first().getAttribute("href")).startsWith(`/artist/${channelId}`));
    assert((await result.getByRole("link", { name: "View playlist Blue essentials", exact: true }).getAttribute("href")).startsWith(`/youtube-playlist/${playlist.id}`));
    assert.equal(await result.getByRole("button", { name: "Request this song", exact: true }).count(), 0, "YouTube-sourced results have no request button");
    assert.equal(await result.locator("select[aria-label='Sort search results']").count(), 0, "Sort is a Songs-tab control");
    assert.equal(await result.locator("select[aria-label='Filter song duration']").count(), 1, "All keeps the song length filter");
    assert.equal(searchRequests.find(request => request.q === "Blue" && request.type === "video").limit, undefined, "All previews songs without the Songs-tab limit");
    await result.getByRole("button", { name: "Songs", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-search-track]").length === 6);
    await result.getByRole("button", { name: "Load more results", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-search-track]").length === 8);
    assert.equal(new Set(await result.locator("[data-search-track]").evaluateAll(nodes => nodes.map(node => node.dataset.searchTrack))).size, 8, "Duplicate continuation item removed");
    assert(searchRequests.some(request => request.pageToken === "synthetic-page-2"));
    assert(searchRequests.some(request => request.pageToken === "synthetic-page-2" && request.limit === "50"), "The Songs tab asks for 50 and YouTube mode still loads more pages");
    await result.getByText("Refine search", { exact: true }).click();
    assert.deepEqual(await result.locator("select[aria-label='Filter song duration'] option").allTextContents(), ["Any length", "Under 4 min", "4 to 20 min", "Over 20 min"], "YouTube mode keeps its length buckets");
    await result.getByLabel("Sort search results", { exact: true }).selectOption("date");
    await page.waitForURL(url => url.searchParams.get("order") === "date");
    await page.waitForFunction(() => document.querySelectorAll("[data-search-track]").length === 6);
    await result.getByRole("button", { name: "Artists", exact: true }).click();
    await result.getByRole("link", { name: "Blue Artist Artist", exact: true }).waitFor();
    assert(new URL(page.url()).pathname === "/search/Blue", "Artist filter stays on search");
    assert.equal(new URL(page.url()).searchParams.get("order"), null, "Changing tab drops the Songs-tab sort");
    assert.equal(await result.locator("details").count(), 0, "Artists have no Refine controls");
    await result.getByRole("button", { name: "Playlists", exact: true }).click();
    await result.getByRole("link", { name: "View playlist Blue essentials", exact: true }).waitFor();
    const input = page.getByRole("combobox", { name: "Search songs, artists, playlists, and genres", exact: true });
    if (device === "mobile") {
    await input.fill("Blue");
    const suggestions = page.locator("[data-search-suggest='true']");
    await suggestions.getByRole("gridcell", { name: "Open artist Blue Artist", exact: true }).waitFor();
    await suggestions.getByRole("gridcell", { name: "Play Blue song 1", exact: true }).waitFor();
    const urlBeforeFill = page.url();
    await suggestions.getByRole("button", { name: "Use suggestion Blue song 1", exact: true }).click();
    assert.equal(await input.inputValue(), "Blue song 1");
    assert.equal(page.url(), urlBeforeFill, "Fill arrow edits query without navigation");
    await input.fill("Blue");
    await suggestions.getByRole("gridcell", { name: "Play Blue song 1", exact: true }).waitFor();
    const liveSong = suggestions.getByRole("gridcell", { name: "Play Blue song 1", exact: true }).locator("..");
    await liveSong.getByRole("button", { name: "Queue options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add to queue", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await input.click();
    await suggestions.getByRole("gridcell", { name: "Play Blue song 1", exact: true }).waitFor();
    await liveSong.getByRole("button", { name: "Save to Liked Songs", exact: true }).click();
    await liveSong.getByRole("button", { name: "Remove from Liked Songs", exact: true }).waitFor();
    assert(writes.some(write => write.endpoint === "favourite"), "Live result saves through favourites API");
    await input.click();
    await suggestions.getByRole("gridcell", { name: "Play Blue song 1", exact: true }).click();
    await page.locator("[data-testid='player-dock']").waitFor();
    assert.equal(await input.getAttribute("aria-expanded"), "false", "Playback closes live search");
    await input.click();
    await page.getByRole("button", { name: "Clear search", exact: true }).click();
    assert.equal(await input.inputValue(), "");
    await page.getByRole("button", { name: "Close search suggestions", exact: true }).click();
    assert.equal(await input.getAttribute("aria-expanded"), "false");
    await input.fill("Blue");
    await suggestions.getByRole("gridcell", { name: "Open artist Blue Artist", exact: true }).waitFor();
    // Simulated keyboard viewport: this verifies layout geometry, not an OS keyboard.
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, "height", { configurable: true, value: 420 });
      window.visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => {
      const rect = document.querySelector("[data-search-suggest='true']")?.getBoundingClientRect();
      return rect && rect.top >= 0 && rect.height > 0 && rect.bottom <= 421;
    });
    await page.evaluate(() => {
      delete window.visualViewport.height;
      window.visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => {
      const popup = document.querySelector("[data-search-suggest='true']")?.getBoundingClientRect();
      const chrome = [document.querySelector(".app-player"), document.querySelector(".app-tabbar")].find(node => node?.getBoundingClientRect().height > 0)?.getBoundingClientRect();
      return popup && chrome && Math.abs(popup.bottom - chrome.top) <= 2;
    });
    await page.screenshot({ path: path.join(output, `${device}-live-search.png`) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false, "Live search fits viewport");
    await suggestions.getByRole("gridcell", { name: "Open artist Blue Artist", exact: true }).click();
    await page.waitForURL(url => url.pathname === `/artist/${channelId}`);
    assert.equal(await input.getAttribute("aria-expanded"), "false", "Artist option navigates directly and closes popup");
    assert(writes.some(write => write.endpoint === "search-history" && write.payload.term === "Blue"), "Artist click records originating query");
    } else {
      await input.fill("Blue typing");
      await page.waitForURL(url => url.pathname === "/search/Blue%20typing" && !url.searchParams.has("type"));
      const typed = page.getByRole("region", { name: "Search results for Blue typing", exact: true });
      await typed.locator("[data-search-track]").first().waitFor();
      assert.equal(await input.evaluate(node => node === document.activeElement), true, "Desktop typing keeps focus");
      assert.equal(await input.getAttribute("aria-expanded"), "false", "Desktop renders full results rather than suggestions");
      await page.goBack({ waitUntil: "domcontentloaded" });
      await pause(600);
      assert.equal(new URL(page.url()).pathname, "/search/Blue", "Back navigation is not replaced by the focused input");
      assert.equal(new URL(page.url()).searchParams.get("type"), "channel");
      await input.fill("Blue retype");
      await input.fill("Blue typing");
      await page.waitForURL(url => url.pathname === "/search/Blue%20typing" && !url.searchParams.has("type"));
      await typed.locator("[data-search-track]").first().waitFor();
      const row = typed.locator("[data-search-track]").first();
      await row.getByRole("button", { name: "Queue options", exact: true }).click();
      await page.getByRole("menuitem", { name: "Add to queue", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await row.getByRole("button", { name: "Save to Liked Songs", exact: true }).click();
      await row.getByRole("button", { name: "Remove from Liked Songs", exact: true }).waitFor();
      await row.getByRole("button", { name: "Play Blue song 1", exact: true }).click();
      await page.locator("[data-testid='player-dock']").waitFor();
      await page.screenshot({ path: path.join(output, "desktop-search-results.png") });
      await input.click();
      await page.getByRole("button", { name: "Clear search", exact: true }).click();
      assert.equal(await input.inputValue(), "");
      await input.press("Escape");
      assert.equal(await input.getAttribute("aria-expanded"), "false");
    }
    const artistQuerySaved = page.waitForResponse(response => {
      const request = response.request();
      return new URL(response.url()).pathname === "/api/searches"
        && request.method() === "POST"
        && request.postDataJSON()?.term === "Blue Artist";
    });
    if (device === "mobile") {
      await input.fill("Blue Artist");
      await page.locator("[data-search-suggest='true']").getByRole("gridcell", { name: "Blue Artist", exact: true }).click();
      await page.waitForURL(url => url.pathname === "/search/Blue%20Artist");
      await page.getByRole("region", { name: "Search results for Blue Artist", exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, "/search/Blue%20Artist", "Query suggestion opens search results instead of an artist channel");
      await input.fill("Another search");
    }
    await input.fill("Blue Artist");
    await input.press("Enter");
    await page.waitForURL(url => url.pathname === "/search/Blue%20Artist");
    await page.getByRole("region", { name: "Search results for Blue Artist", exact: true }).waitFor();
    assert.equal((await artistQuerySaved).status(), 200, "Search results save query history after loading");
    assert(writes.some(write => write.endpoint === "search-history" && write.payload.term === "Blue Artist"), "Artist-name submission records query and opens the search index");
    await input.fill("Blue song 1");
    await input.press("Enter");
    await page.waitForURL(url => url.pathname === "/search/Blue%20song%201");
    await page.getByRole("region", { name: "Search results for Blue song 1", exact: true }).waitFor();
    await page.goto(origin + "/search/No%20synthetic%20matches", { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "No music found", exact: true }).waitFor();
    await page.goto(origin + "/search/Catalog%20Choir", { waitUntil: "domcontentloaded" });
    const catalogResult = page.getByRole("region", { name: "Search results for Catalog Choir", exact: true });
    // An exact catalog artist match becomes the Top result once the artist results load.
    await catalogResult.getByRole("region", { name: "Top result", exact: true }).locator(`a[href^="/artist/${mbid}?"]`).waitFor();
    const artistHrefs = await catalogResult.locator("a[href^='/artist']").evaluateAll(nodes => nodes.map(node => node.getAttribute("href")));
    assert(artistHrefs.length >= 4 && artistHrefs.every(href => href.startsWith(`/artist/${mbid}?`)), `Top result, song credits and artist card open the MusicBrainz artist page: ${artistHrefs}`);
    assert((await catalogResult.getByRole("link", { name: "View playlist Choral", exact: true }).getAttribute("href")).startsWith(`/youtube-playlist/${encodeURIComponent(catalogList.id)}?`), "Catalog lists link by slug");
    await catalogResult.getByRole("button", { name: "Request this song", exact: true }).click();
    await catalogResult.getByRole("status").filter({ hasText: requestSent }).waitFor();
    assert.deepEqual(writes.filter(write => write.endpoint === "song-request"), [{ endpoint: "song-request", method: "POST", payload: { query: "Catalog Choir" } }], "One request carries the searched text");
    assert.equal(await catalogResult.getByRole("button", { name: "Request this song", exact: true }).count(), 0, "The button turns into the confirmation");
    const requested = catalogResult.getByRole("button", { name: "Requested", exact: true });
    assert.equal(await requested.getAttribute("aria-disabled"), "true", "Requested stays as a button that does nothing");
    assert.equal(await requested.evaluate(node => node === document.activeElement), true, "Focus stays on the button after the request");
    if (device === "desktop") { // phones hide card play buttons (globals.css): the card opens the list instead
      await catalogResult.getByRole("button", { name: "Play playlist Choral", exact: true }).click();
      await page.getByText("This playlist has no songs that can play right now.", { exact: true }).waitFor();
    }
    const catalogSongsTab = page.waitForResponse(response => {
      const params = new URL(response.url()).searchParams;
      return params.get("q") === "Catalog Choir" && params.get("type") === "video" && params.get("limit") === "50";
    });
    await catalogResult.getByRole("button", { name: "Songs", exact: true }).click();
    await catalogSongsTab;
    await catalogResult.getByRole("button", { name: "Request this song", exact: true }).waitFor();
    assert.equal(await catalogResult.locator("[data-search-track]").count(), 2);
    assert.equal(await catalogResult.getByRole("button", { name: "Load more results", exact: true }).count(), 0, "The catalog answers the Songs tab in one page");
    await catalogResult.getByText("Refine search", { exact: true }).click();
    assert.equal(await catalogResult.locator("select[aria-label='Sort search results']").count(), 1, "The Songs tab has Sort");
    assert.deepEqual(await catalogResult.locator("select[aria-label='Filter song duration'] option").allTextContents(), ["Any length", "Under 4 min", "4 min or longer"], "Catalog length buckets");
    signedIn = false;
    await page.goto(origin + "/search/Catalog%20missing%20song", { waitUntil: "domcontentloaded" });
    const missing = page.getByRole("region", { name: "Search results for Catalog missing song", exact: true });
    await missing.getByRole("heading", { name: "We don’t have “Catalog missing song” yet", exact: true }).waitFor();
    await missing.getByText("Check the spelling, or log in to ask us to add it.", { exact: true }).waitFor();
    assert.equal(await missing.getByRole("heading", { name: "No music found", exact: true }).count(), 0, "The catalog has its own empty state");
    assert.equal(await missing.getByRole("link", { name: "Log in to request it", exact: true }).getAttribute("href"), `/login?callbackUrl=${encodeURIComponent("/search/Catalog%20missing%20song")}`, "Log in comes back to this search");
    assert.equal(await missing.getByRole("link", { name: "Browse music", exact: true }).getAttribute("href"), "/search");
    assert.equal(await missing.getByRole("button", { name: "Request this song", exact: true }).count(), 0, "Signed-out visitors cannot send a request");
    signedIn = true;
    await page.goto(origin + "/search/Catalog%20missing%20song", { waitUntil: "domcontentloaded" });
    await missing.getByRole("button", { name: "Request this song", exact: true }).waitFor();
    await missing.getByText("Check the spelling, or ask us to add it.", { exact: true }).waitFor();
    const emptyPanel = missing.locator(".glass-panel").filter({ hasText: "We don’t have" });
    assert.deepEqual(await emptyPanel.locator("a, button").allTextContents(), ["Request this song", "Browse music"], "Request is the main action, Browse music second");
    await missing.getByRole("button", { name: "Request this song", exact: true }).click();
    await missing.getByRole("status").filter({ hasText: requestSent }).waitFor();
    assert.equal(await missing.getByRole("button", { name: "Request this song", exact: true }).count(), 0, "The empty state confirms the request");
    assert.equal(await missing.getByRole("button", { name: "Requested", exact: true }).evaluate(node => node === document.activeElement && node.getAttribute("aria-disabled") === "true"), true, "The empty state keeps focus on a Requested button");
    assert.deepEqual(writes.filter(write => write.endpoint === "song-request").map(write => write.payload.query), ["Catalog Choir", "Catalog missing song"]);
    await page.goto(origin + "/search/Catalog%20request%20limit", { waitUntil: "domcontentloaded" });
    const limited = page.getByRole("region", { name: "Search results for Catalog request limit", exact: true });
    await limited.getByRole("button", { name: "Request this song", exact: true }).click();
    await limited.getByRole("alert").filter({ hasText: requestLimit }).waitFor();
    assert.equal(await limited.getByRole("button", { name: "Request this song", exact: true }).isEnabled(), true, "After the limit message the request can be tried again");
    failSearch = true;
    await page.goto(origin + "/search/Synthetic%20outage", { waitUntil: "domcontentloaded" });
    await page.getByText("Search is temporarily unavailable", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false, "No horizontal page overflow");
    assert.deepEqual(errors, [], "No unhandled UI exceptions");
    results.push({ device, passed: true, coverage: ["recent removal", "mixed results", "song preview", "filters", "pagination deduplication", "artist links", "playlist links", ...(device === "mobile" ? ["Home-to-Search focus", "mobile input font", "query fill", "live track menu", "simulated keyboard viewport"] : ["desktop live results", "non-search empty focus", "track menu"]), "save track", "playback dispatch", "clear", "dismiss", "explicit artist navigation", "artist-name search index", "query history", "song submission opens results", "empty results", "browse tiles open list names", "Songs-tab limit", "Sort only on Songs", "length buckets per mode", "catalog MusicBrainz artist links", "catalog list slugs", "catalog song request", "empty playlist toast", "catalog empty state", "signed-out request hint", "request limit message", "API failure", "overflow", "unhandled errors"] });
    await context.close();
  }
  fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
})().catch(async error => { await currentPage?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {}); console.error(error); process.exitCode = 1; }).finally(async () => { await browser?.close(); server.kill("SIGTERM"); log.end(); });
