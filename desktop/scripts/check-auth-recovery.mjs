import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import * as auth from "../src/authFlow.mjs";

const main = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
const exchangeSource = main.slice(main.indexOf("async function exchangeDesktopAuth("), main.indexOf("async function handleDeepLink("));
const loadSource = main.slice(main.indexOf("async function loadApplication("), main.indexOf("async function enterSafeMode("));
const startSource = main.slice(main.indexOf("async function startDesktopAuth("), main.indexOf("async function exchangeDesktopAuth("));

function browserLaunchHarness() {
  const launches = [];
  const context = vm.createContext({
    ...auth, Error, authAttempt: null, authStatus: { state: "idle" },
    runtimeFeature: () => true, app: { isPackaged: true },
    appUrl: "https://heykasa.vercel.app", isSafeDesktopOpenUrl: () => true,
    setAuthStatus: (state, detail) => (context.authStatus = { state, detail }),
    shell: { openExternal: () => new Promise((resolve, reject) => launches.push({ resolve, reject })) },
  });
  vm.runInContext(startSource, context);
  return { context, launches, start: () => context.startDesktopAuth() };
}

test("an old browser launch failure cannot erase a newer login attempt", async () => {
  const h = browserLaunchHarness();
  const first = h.start(), second = h.start();
  const currentAttempt = h.context.authAttempt;
  h.launches[1].resolve(); await second;
  h.launches[0].reject(new Error("old launch failed")); await first;
  assert.equal(h.context.authAttempt, currentAttempt);
  assert.equal(h.context.authStatus.state, "waiting");
});

test("browser launch failure after policy revocation preserves disabled status", async () => {
  const h = browserLaunchHarness();
  const pending = h.start();
  h.context.authAttempt = null;
  h.context.authStatus = { state: "disabled", detail: "policy" };
  h.launches[0].reject(new Error("launch failed")); await pending;
  assert.equal(h.context.authStatus.state, "disabled");
});

test("current browser launch failure clears its own attempt and reports an error", async () => {
  const h = browserLaunchHarness();
  const pending = h.start();
  h.launches[0].reject(new Error("launch failed")); await pending;
  assert.equal(h.context.authAttempt, null);
  assert.equal(h.context.authStatus.state, "error");
});

function harness({ navigationFails = false, exchangeFails = false, exchangeHangs = false, delayed = false, cookieDelayed = false } = {}) {
  const attempt = auth.createDesktopAuthAttempt();
  const states = [], cookies = [];
  let offline = 0, requests = 0, signal, deadline, release;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = new AbortController();
  const context = vm.createContext({
    ...auth, URL, Error,
    authAttempt: attempt, runtimeFeature: () => true,
    appUrl: "https://heykasa.vercel.app", logger: { error() {}, warn() {} },
    AbortSignal: { timeout: milliseconds => { deadline = milliseconds; return controller.signal; } },
    setAuthStatus: state => states.push(state), focusMainWindow() {},
    mainWindow: { isDestroyed: () => false, loadURL: async () => { if (navigationFails) throw new Error("network unavailable"); } },
    showOfflineScreen: async () => { offline++; },
    desktopSession: () => ({ cookies: { set: async value => { cookies.push(value); if (cookieDelayed) await gate; }, remove: async () => {} } }),
    net: { fetch: async (_url, options) => {
      requests++;
      signal = options.signal;
      if (delayed) await gate;
      if (exchangeHangs) return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("exchange timed out")), { once: true });
      });
      if (exchangeFails) throw new Error("exchange failed");
      return { ok: true, json: async () => ({ cookieName: "__Secure-next-auth.session-token", sessionToken: "test-session", expiresAt: Date.now() / 1000 + 3600 }) };
    } },
  });
  vm.runInContext(loadSource + exchangeSource, context);
  return { states, cookies, get requests() { return requests; }, get offline() { return offline; }, get signal() { return signal; }, get deadline() { return deadline; },
    expire: () => controller.abort(),
    release,
    replaceAttempt: () => { context.authAttempt = auth.createDesktopAuthAttempt(); states.push("waiting"); },
    run: () => context.exchangeDesktopAuth(`heykasa://auth?code=${"a".repeat(40)}&state=${attempt.state}`) };
}

test("successful sign-in survives a subsequent network navigation failure", async () => {
  const h = harness({ navigationFails: true });
  assert.equal(await h.run(), true);
  assert.equal(h.cookies.length, 1);
  assert.equal(h.cookies[0].httpOnly, true);
  assert.equal(h.cookies[0].secure, true);
  assert.equal(h.offline, 1);
  assert.equal(h.states.at(-1), "authenticated");
  assert(!h.states.includes("error"));
});

test("an older browser callback leaves the current sign-in attempt intact", async () => {
  const h = harness(); h.replaceAttempt();
  assert.equal(await h.run(), false);
  assert.equal(h.states.at(-1), "waiting");
  assert.equal(h.requests, 0);
});

test("duplicate callbacks only exchange a one-time grant once", async () => {
  const h = harness({ delayed: true });
  const first = h.run(), duplicate = h.run();
  h.release(); await Promise.all([first, duplicate]);
  assert.equal(h.requests, 1);
  assert.equal(h.cookies.length, 1);
  assert.equal(h.states.at(-1), "authenticated");
});

test("a callback delivered again after success cannot turn authentication into an error", async () => {
  const h = harness();
  assert.equal(await h.run(), true);
  assert.equal(await h.run(), false);
  assert.equal(h.requests, 1);
  assert.equal(h.states.at(-1), "authenticated");
});

test("exchange requests carry a bounded deadline", async () => {
  const h = harness();
  await h.run();
  assert(h.signal instanceof AbortSignal);
  assert(h.deadline > 0 && h.deadline <= 30000);
});

test("failed exchange never installs a session or claims authentication", async () => {
  const h = harness({ exchangeFails: true });
  assert.equal(await h.run(), false);
  assert.equal(h.cookies.length, 0);
  assert.equal(h.offline, 0);
  assert.equal(h.states.at(-1), "error");
});

test("deadline expiry leaves exchanging state without installing a session", async () => {
  const h = harness({ exchangeHangs: true });
  const pending = h.run();
  h.expire();
  assert.equal(await pending, false);
  assert.equal(h.cookies.length, 0);
  assert.equal(h.states.at(-1), "error");
});

test("a superseded exchange response cannot install the earlier account session", async () => {
  const h = harness({ delayed: true });
  const pending = h.run(); h.replaceAttempt(); h.release();
  assert.equal(await pending, false);
  assert.equal(h.cookies.length, 0);
  assert.equal(h.states.at(-1), "waiting");
});

test("a superseded exchange failure cannot overwrite the new sign-in attempt", async () => {
  const h = harness({ delayed: true, exchangeFails: true });
  const pending = h.run(); h.replaceAttempt(); h.release();
  assert.equal(await pending, false);
  assert.equal(h.states.at(-1), "waiting");
});

test("completion of an accepted cookie write cannot erase a newer sign-in attempt", async () => {
  const h = harness({ cookieDelayed: true });
  const pending = h.run(); await new Promise(setImmediate);
  assert.equal(h.cookies.length, 1, "The earlier session write was already accepted");
  h.replaceAttempt(); h.release();
  assert.equal(await pending, false);
  assert.equal(h.states.at(-1), "waiting");
});

test("a hung first load falls back to the retrying offline screen", () => {
  assert.match(loadSource, /APP_LOAD_TIMEOUT_MS/);
  assert.match(loadSource, /isLoading\(\)[\s\S]*showOfflineScreen\(window\)/);
  assert.match(loadSource, /finally\s*\{\s*globalThis\.clearTimeout\?\.\(watchdog\)/);
});
