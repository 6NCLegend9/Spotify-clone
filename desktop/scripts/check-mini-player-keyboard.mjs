import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, protocol, session } from "electron";
import { LOCAL_UI_SCHEME, installLocalPages, localPageUrl } from "../src/localPages.mjs";

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "haykasa-mini-keyboard-")));
protocol.registerSchemesAsPrivileged([{ scheme: LOCAL_UI_SCHEME, privileges: { standard: true, secure: true } }]);
// Runs inside the page. Kept as a function so the same checks can run in any Chromium.
const probe = function () {
  const track = { hasTrack: true, title: "Keyboard test", artist: "QA", canPlay: true, canPrev: true, canSkip: true, playing: false, position: 3725, duration: 7325 };
  render(track);
  const observations = [];
  for (const id of ["open", "prev", "play", "skip", "hide"]) {
    document.getElementById(id).focus();
    render({ ...track, playing: true });
    observations.push({ expected: id, actual: document.activeElement.id });
  }
  document.getElementById("skip").focus();
  render({ ...track, canSkip: false });
  const disabledFocus = document.activeElement.id;
  render({ ...track, title: "A title long enough to run under the Hide button if nothing stopped it ".repeat(3), artist: "An artist name that is also far too long for one line ".repeat(3) });
  const box = (id) => document.getElementById(id).getBoundingClientRect();
  const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
  const buttons = ["open", "prev", "play", "skip", "hide"];
  const layout = {
    inside: [...buttons, "title", "artist", "time"].every((id) => { const r = box(id); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }),
    titleClearOfHide: apart(box("title"), box("hide")) && apart(box("artist"), box("hide")),
    controlsApart: buttons.every((a, i) => buttons.slice(i + 1).every((b) => apart(box(a), box(b)))) && apart(box("skip"), box("time")),
    smallestTarget: Math.min(...buttons.map((id) => Math.min(box(id).width, box(id).height))),
  };
  render({ hasTrack: false });
  const empty = { hint: box("empty").width > 0, player: box("pane").width > 0 || box("open").width > 0, hide: box("hide").width > 0 };
  return { observations, disabledFocus, layout, empty, size: [innerWidth, innerHeight] };
};
let window;
app.whenReady().then(async () => {
  let passed = false;
  try {
    // The real window size (main.mjs createMiniPlayer), so the layout checks mean something.
    window = new BrowserWindow({ show: false, frame: false, useContentSize: true, width: 380, height: 104, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    installLocalPages(session.defaultSession);
    await window.loadURL(localPageUrl("miniPlayer.html"));
    const result = await window.webContents.executeJavaScript(`(${probe})()`);
    for (const { expected, actual } of result.observations) assert.equal(actual, expected, `${expected} retains focus after playback update`);
    assert.equal(result.disabledFocus, "play", "Focus moves from a button that got disabled to Play");
    assert.deepEqual(result.layout, { inside: true, titleClearOfHide: true, controlsApart: true, smallestTarget: result.layout.smallestTarget });
    assert(result.layout.smallestTarget >= 44, `every button is a 44px target (${result.layout.smallestTarget})`);
    // The window the page is drawn for (main.mjs createMiniPlayer), with 2px of slack for the platform.
    assert(Math.abs(result.size[0] - 380) <= 2 && Math.abs(result.size[1] - 104) <= 2, `the layout was checked at about 380x104 (${result.size.join("x")})`);
    assert.deepEqual(result.empty, { hint: true, player: false, hide: true });
    passed = true;
    console.log(`PASS: actual mini-player DOM keeps keyboard focus across playback updates, never leaves it on a disabled control, and fits its window (${result.size.join("x")}) with a long title and 44px buttons`);
  } catch (error) { console.error(error); }
  finally { window?.destroy(); app.exit(passed ? 0 : 1); }
});
