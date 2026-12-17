import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import * as transitions from "../src/utils/transitions.mjs";
import {
  MAX_SAVED_TRANSITIONS,
  parseTransition,
  parseTransitionPair,
  publicTransitions,
  removeTransition,
  upsertTransition,
} from "../src/utils/transitionStore.mjs";

const A = "dQw4w9WgXcQ";
const B = "9bZkp7q19f0";
const C = "kJQP7kiw5Fk";
const id = (n) => `v${String(n).padStart(10, "0")}`;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a valid save keeps only the known fields", () => {
  assert.deepEqual(parseTransition({ from: A, to: B, style: "blend", bars: 4, updatedAt: "x", $set: 1 }), { from: A, to: B, style: "blend", bars: 4 });
  for (const style of transitions.TRANSITION_STYLES) for (const bars of transitions.BAR_CHOICES) {
    assert.ok(parseTransition({ from: A, to: B, style, bars }));
  }
  assert.deepEqual(parseTransitionPair({ from: A, to: B, style: "nope" }), { from: A, to: B });
});

test("bad ids, styles and lengths are refused", () => {
  const good = { from: A, to: B, style: "fade", bars: 2 };
  for (const body of [null, undefined, [], "x", {}]) assert.equal(parseTransition(body), null);
  for (const from of ["short", `${A}x`, "dQw4w9WgXc$", { $gt: "" }, 12345678901, ["dQw4w9WgXcQ"]]) {
    assert.equal(parseTransition({ ...good, from }), null);
    assert.equal(parseTransitionPair({ from: A, to: from }), null);
  }
  for (const style of ["AUTO", "", "crossfade", "constructor", null]) assert.equal(parseTransition({ ...good, style }), null);
  for (const bars of ["2", 3, 0, -1, 1.5, NaN, null]) assert.equal(parseTransition({ ...good, bars }), null);
});

test("saving replaces the same pair, newest last, without touching the input", () => {
  const t0 = new Date("2026-01-01"), t1 = new Date("2026-02-01");
  const start = [{ from: A, to: B, style: "fade", bars: 1, updatedAt: t0 }, { from: B, to: A, style: "rise", bars: 2, updatedAt: t0 }];
  const next = upsertTransition(start, { from: A, to: B, style: "blend", bars: 4 }, t1);
  assert.deepEqual(next, [{ from: B, to: A, style: "rise", bars: 2, updatedAt: t0 }, { from: A, to: B, style: "blend", bars: 4, updatedAt: t1 }]);
  assert.equal(start[0].style, "fade");
  assert.equal(upsertTransition(undefined, { from: A, to: C, style: "auto", bars: 2 }, t1).length, 1);
});

test("the list is capped and the oldest saves drop first", () => {
  const full = Array.from({ length: MAX_SAVED_TRANSITIONS }, (_, n) => ({ from: id(n), to: A, style: "fade", bars: 1, updatedAt: new Date(n) }));
  const next = upsertTransition(full, { from: B, to: C, style: "rise", bars: 2 });
  assert.equal(next.length, MAX_SAVED_TRANSITIONS);
  assert.equal(next[0].from, id(1));
  assert.equal(next.at(-1).from, B);
  // Re-saving an existing pair does not push anything out.
  assert.equal(upsertTransition(full, { from: id(0), to: A, style: "blend", bars: 4 })[0].from, id(1));
  assert.equal(upsertTransition(full, { from: id(0), to: A, style: "blend", bars: 4 }).length, MAX_SAVED_TRANSITIONS);
});

test("reset removes only that direction and reports no change when nothing was saved", () => {
  const list = [{ from: A, to: B, style: "fade", bars: 1 }, { from: B, to: A, style: "rise", bars: 2 }];
  assert.deepEqual(removeTransition(list, { from: A, to: B }), [{ from: B, to: A, style: "rise", bars: 2 }]);
  assert.equal(removeTransition(list, { from: A, to: C }), null);
  assert.equal(removeTransition(undefined, { from: A, to: B }), null);
});

test("only well-formed stored entries are sent to the client", () => {
  const when = new Date("2026-03-01");
  assert.deepEqual(publicTransitions([
    { from: A, to: B, style: "blend", bars: 4, updatedAt: when, _id: "x" },
    { from: A, to: B, style: "loud", bars: 4 },
    null,
  ]), [{ from: A, to: B, style: "blend", bars: 4, updatedAt: when }]);
  assert.deepEqual(publicTransitions(undefined), []);
});

test("routes, schema, export and account deletion are wired", () => {
  const route = read("src/app/api/transitions/route.js");
  assert.match(route, /export async function GET[\s\S]*getAuthenticatedAccount\(request\)/);
  assert.match(route, /if \(!isTrustedRequestOrigin\(request\)\) return apiError\("FORBIDDEN"\);\s*try \{\s*const \{ user, userData \} = await getAuthenticatedAccount/);
  assert.match(route, /isRateLimited\(`transitions:\$\{user\._id\}`/);
  assert.match(route, /export const PUT = write\(parseTransition, upsertTransition/);
  assert.match(route, /export const DELETE = write\(parseTransitionPair, removeTransition/);
  assert.match(route, /"Cache-Control": "private, no-store"/);
  const model = read("src/models/UserData.js");
  assert.match(model, /transitions: \{[\s\S]*?enum: TRANSITION_STYLES[\s\S]*?enum: BAR_CHOICES[\s\S]*?values\.length <= MAX_SAVED_TRANSITIONS/);
  assert.match(read("src/app/api/account/export/route.js"), /transitions: userData\.transitions \|\| \[\]/);
  // Transitions live in UserData, which account deletion removes whole.
  assert.match(read("src/app/api/deleteAccount/route.js"), /UserData\.deleteOne\(\{ _id: current\.userData \}, \{ session \}\)/);
  assert.match(read("src/redux/store.js"), /transitions: transitionsReducer/);
});

// The slice and client service, loaded as the app would with a stub server.
function loadClient() {
  const createSlice = ({ name, initialState, reducers }) => ({
    actions: Object.fromEntries(Object.keys(reducers).map((key) => [key, (payload) => ({ type: `${name}/${key}`, payload })])),
    reducer: (state = initialState, action) => {
      const [scope, key] = action.type.split("/");
      return scope === name && reducers[key] ? reducers[key](state, action) : state;
    },
  });
  const server = { calls: [], pending: [] };
  const requestJson = (url, options = {}) => {
    server.calls.push({ url, method: options.method || "GET", body: options.body });
    return new Promise((resolve, reject) => server.pending.push({ resolve, reject }));
  };
  const modules = {
    "@reduxjs/toolkit": { createSlice },
    "@/utils/transitions.mjs": transitions,
    "@/services/http": { requestJson },
  };
  const load = (path) => {
    const file = new URL(`../${path}`, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    const mod = { exports: {} };
    const fallback = createRequire(file);
    new Function("require", "module", "exports", outputText)((name) => modules[name] || fallback(name), mod, mod.exports);
    return mod.exports;
  };
  const slice = load("src/redux/features/transitionsSlice.js");
  modules["@/redux/features/transitionsSlice"] = slice;
  const api = load("src/services/transitionsApi.js");
  let state = { transitions: slice.default(undefined, { type: "@@init" }) };
  const getState = () => state;
  const dispatch = (action) => {
    if (typeof action === "function") return action(dispatch, getState);
    state = { transitions: slice.default(state.transitions, action) };
    return action;
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return { api, slice, server, dispatch, getState, flush };
}

const key = transitions.transitionKey;

test("sign-in loads the list; signing out clears it", async () => {
  const { api, server, dispatch, getState, flush } = loadClient();
  const loading = dispatch(api.syncTransitions("account:1"));
  await flush();
  server.pending.shift().resolve({ success: true, data: [{ from: A, to: B, style: "rise", bars: 2 }] });
  await loading;
  assert.deepEqual(getState().transitions, { loaded: true, byPair: { [key(A, B)]: { style: "rise", bars: 2 } } });
  await dispatch(api.syncTransitions("guest"));
  assert.deepEqual(getState().transitions, { loaded: false, byPair: {} });
  assert.equal(server.calls.length, 1);
});

test("a failed save or reset puts the previous transition back", async () => {
  const { api, slice, server, dispatch, getState, flush } = loadClient();
  dispatch(slice.loadTransitions([{ from: A, to: B, style: "fade", bars: 1 }]));

  const saving = dispatch(api.saveTransition({ from: A, to: B, style: "blend", bars: 4 }));
  assert.deepEqual(getState().transitions.byPair[key(A, B)], { style: "blend", bars: 4 }, "applied at once");
  assert.deepEqual(server.calls.at(-1), { url: "/api/transitions", method: "PUT", body: { from: A, to: B, style: "blend", bars: 4 } });
  await flush();
  server.pending.shift().reject(new Error("offline"));
  await assert.rejects(saving, /offline/);
  assert.deepEqual(getState().transitions.byPair[key(A, B)], { style: "fade", bars: 1 });

  const resetting = dispatch(api.deleteTransition({ from: A, to: B }));
  assert.equal(getState().transitions.byPair[key(A, B)], undefined);
  assert.deepEqual(server.calls.at(-1), { url: "/api/transitions", method: "DELETE", body: { from: A, to: B } });
  await flush();
  server.pending.shift().reject(new Error("offline"));
  await assert.rejects(resetting);
  assert.deepEqual(getState().transitions.byPair[key(A, B)], { style: "fade", bars: 1 });

  const fresh = dispatch(api.saveTransition({ from: B, to: C, style: "rise", bars: 1 }));
  await flush();
  server.pending.shift().reject(new Error("offline"));
  await assert.rejects(fresh);
  assert.equal(key(B, C) in getState().transitions.byPair, false, "a new pair that failed is removed again");
});

test("a late failure does not undo a newer change or reach another account", async () => {
  const { api, server, dispatch, getState, flush } = loadClient();
  const first = dispatch(api.saveTransition({ from: A, to: B, style: "fade", bars: 1 }));
  const second = dispatch(api.saveTransition({ from: A, to: B, style: "blend", bars: 2 }));
  await flush();
  server.pending[1].resolve({ success: true, data: [] });
  server.pending[0].reject(new Error("offline"));
  await second;
  await assert.rejects(first);
  assert.deepEqual(getState().transitions.byPair[key(A, B)], { style: "blend", bars: 2 });

  const lost = dispatch(api.deleteTransition({ from: A, to: B }));
  const switching = dispatch(api.syncTransitions("account:2"));
  await flush();
  server.pending.at(-1).resolve({ success: true, data: [] });
  await switching;
  server.pending.at(-2).reject(new Error("offline"));
  await assert.rejects(lost);
  assert.deepEqual(getState().transitions.byPair, {}, "the old account's pair stays out of the new account");
});

test("a failed load retries when back online or shown, at most 5 times, and stops on account change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { api, server, dispatch, getState, flush } = loadClient();
  const listeners = {};
  const doc = { visibilityState: "visible", addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: (type) => { delete listeners[type]; } };
  const env = { document: doc, addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: (type) => { delete listeners[type]; } };
  const controller = new AbortController();
  const done = dispatch(api.keepTransitionsLoaded("account:1", controller.signal, env));
  await flush();
  server.pending.shift().reject(new Error("offline"));
  await done;
  assert.equal(server.calls.length, 1);
  assert.equal(typeof listeners.online, "function", "listens for online after a failure");

  listeners.online();
  assert.equal(server.calls.length, 2, "online retries at once");
  await flush();
  server.pending.shift().reject(new Error("still offline"));
  await flush();
  doc.visibilityState = "hidden";
  listeners.visibilitychange();
  t.mock.timers.tick(10_000);
  assert.equal(server.calls.length, 2, "a hidden tab does not retry");
  doc.visibilityState = "visible";
  listeners.visibilitychange();
  assert.equal(server.calls.length, 3, "shown again after the 2 s gap retries");
  listeners.online();
  assert.equal(server.calls.length, 3, "one request at a time");
  await flush();
  server.pending.shift().resolve({ success: true, data: [{ from: A, to: B, style: "fade", bars: 1 }] });
  await flush(); await flush();
  assert.equal(getState().transitions.loaded, true);
  t.mock.timers.tick(60_000);
  listeners.online();
  assert.equal(server.calls.length, 3, "no retry once loaded");

  // Bounded: a load that keeps failing stops after TRANSITION_RETRIES tries.
  const other = loadClient();
  const failing = new AbortController();
  const ls = {};
  const env2 = { addEventListener: (type, fn) => { ls[type] = fn; }, removeEventListener: (type) => { delete ls[type]; } };
  const first = other.dispatch(other.api.keepTransitionsLoaded("account:2", failing.signal, env2));
  await flush();
  other.server.pending.shift().reject(new Error("x"));
  await first;
  for (let n = 0; n < 10; n += 1) {
    t.mock.timers.tick(120_000);
    ls.online?.();
    await flush();
    other.server.pending.shift()?.reject(new Error("x"));
    await flush();
  }
  assert.equal(other.server.calls.length, 1 + api.TRANSITION_RETRIES);

  // Account change aborts: listeners go and a late answer is dropped.
  const third = loadClient();
  const switching = new AbortController();
  const l3 = {};
  const env3 = { addEventListener: (type, fn) => { l3[type] = fn; }, removeEventListener: (type) => { delete l3[type]; } };
  const loading = third.dispatch(third.api.keepTransitionsLoaded("account:3", switching.signal, env3));
  await flush();
  third.server.pending.shift().reject(new Error("x"));
  await loading;
  t.mock.timers.tick(120_000);
  l3.online();
  switching.abort();
  assert.equal(l3.online, undefined, "listeners removed on account change");
  third.server.pending.shift().resolve({ success: true, data: [{ from: A, to: B, style: "fade", bars: 1 }] });
  await flush(); await flush();
  assert.equal(third.getState().transitions.loaded, false, "the old account's late list is not loaded");
});

test("the editor is a dialog, hidden for signed-out users, reachable from both queue views", () => {
  const editor = read("src/components/MusicPlayer/TransitionEditor.jsx");
  assert.match(editor, /<BottomSheet open=\{open\} onClose=\{onClose\} titleId=\{titleId\}/, "BottomSheet gives role=dialog, focus trap and Escape");
  assert.match(editor, /if \(!loaded\) return null;/, "no button until a signed-in account's transitions have loaded");
  assert.match(editor, /canOverlapPlayback\(\{ \.\.\.pointer, dataSaver \}\)/, "phones are told the songs will not overlap");
  for (const style of transitions.TRANSITION_STYLES) assert.ok(editor.includes(`${style}:`), `copy for ${style}`);
  assert.match(read("src/components/MusicPlayer/MediaPresentation.tsx"), /<TransitionButton from=\{props\.track\} to=\{upcoming\[0\]\} \/>/);
  assert.match(read("src/components/MusicPlayer/QueueEditor.tsx"), /\{index >= boundary && <TransitionButton from=\{index === boundary \? props\.track : props\.queue\[index - 1\]\} to=\{track\} \/>\}/);
  assert.match(read("src/components/SettingsSync.jsx"), /dispatch\(keepTransitionsLoaded\(owner, controller\.signal\)\)/);
});
