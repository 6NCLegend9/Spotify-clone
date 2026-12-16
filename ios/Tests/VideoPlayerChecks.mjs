// Exercise the actual shared Android/iOS document without the network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../HeyKasa/Resources/YouTubePlayer.html", import.meta.url), "utf8");
const script = new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);

function fixture() {
  let now = 0, seconds = 0, events;
  const page = {
    innerWidth: 320, innerHeight: 180,
    window: { addEventListener() {} },
    document: { body: { style: {} }, getElementById: () => null },
    performance: { now: () => now },
    YT: { Player: class {
      constructor(_, options) { events = options.events; }
      setSize() {}
      playVideo() { events.onStateChange({ data: 3 }); }
      pauseVideo() { events.onStateChange({ data: 2 }); }
      seekTo(target) { seconds = target; }
      getCurrentTime() { return seconds; }
      getDuration() { return 180; }
    } },
  };
  script.runInNewContext(page);
  page.onYouTubeIframeAPIReady();
  assert.equal(page.window.kasa(0, true, 0, 0).ready, false);
  events.onReady();
  return {
    poll(ms, play = true, version = 0, seek = 0, target = 0) {
      now += ms;
      return page.window.kasa(version, play, seek, target);
    },
    progress(time) { seconds = time; events.onStateChange({ data: 1 }); },
    events,
  };
}

const stalled = fixture();
assert.equal(stalled.poll(0).state, 3);
assert.equal(stalled.poll(20999).ready, true);
assert.equal(stalled.poll(1).error, -1);

const active = fixture();
active.poll(0);
for (let i = 1; i < 60; i++) {
  active.progress(i);
  assert.equal(active.poll(1000).ready, true);
}
assert.equal(active.poll(21000).error, -1);

// The first poll after a backward seek may still return the old time.
const backward = fixture();
backward.poll(0);
backward.progress(150);
backward.poll(300);
for (let i = 1; i <= 30; i++) {
  backward.progress(i);
  assert.equal(backward.poll(1000).error, 0);
}

const controls = fixture();
controls.poll(0);
controls.poll(20000, false, 1);
assert.equal(controls.poll(90000, false, 1).error, 0);
assert.equal(controls.poll(0, true, 2).state, 3);
assert.equal(controls.poll(20000, true, 2, 1, 29).time, 29);
assert.equal(controls.poll(15000, true, 2, 1, 29).ready, true);
controls.events.onAutoplayBlocked();
assert.equal(controls.poll(60000, true, 2, 1, 29).blocked, true);
controls.events.onError({ data: 100 });
assert.equal(controls.poll(0).error, 100);
console.log("Passed shared video stall, progress, pause, seek, blocked autoplay and error checks.");
