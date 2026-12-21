import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
const placement = source.slice(source.indexOf("function positionMiniPlayer("), source.indexOf("function showMiniPlayerIfReady("));
const cases = [
  { name: "left monitor with negative coordinates", area: { x: -1920, y: 0, width: 1920, height: 1040 }, anchor: { x: -90, y: 1040, width: 24, height: 40 } },
  { name: "monitor above the primary", area: { x: 0, y: -1080, width: 1920, height: 1040 }, anchor: { x: 1830, y: -40, width: 24, height: 40 } },
  { name: "left taskbar", area: { x: 48, y: 0, width: 1872, height: 1080 }, anchor: { x: 0, y: 500, width: 48, height: 24 } },
  { name: "right taskbar", area: { x: 0, y: 0, width: 1872, height: 1080 }, anchor: { x: 1872, y: 1000, width: 48, height: 24 } },
  { name: "top taskbar", area: { x: 0, y: 48, width: 1920, height: 1032 }, anchor: { x: 10, y: 0, width: 24, height: 48 } },
  { name: "missing tray uses cursor monitor", area: { x: 1920, y: 0, width: 1280, height: 984 }, anchor: null },
];
const SIZE = { width: 380, height: 104 };
function place({ area, anchor, placed }) {
  let position;
  const context = vm.createContext({
    miniUserPlaced: Boolean(placed),
    miniWindow: { isDestroyed: () => false, getBounds: () => ({ ...SIZE, x: 0, y: 0, ...placed }), setPosition: (x, y) => { position = { x, y }; } },
    tray: anchor ? { isDestroyed: () => false, getBounds: () => anchor } : null,
    screen: { getCursorScreenPoint: () => ({ x: area.x + 50, y: area.y + 50 }), getDisplayNearestPoint: () => ({ workArea: area }) },
  });
  vm.runInContext(placement, context); context.positionMiniPlayer();
  return position;
}
for (const { name, area, anchor } of cases) test(name, () => {
  const position = place({ area, anchor });
  assert(position.x >= area.x + 8, "left edge remains inside the selected display");
  assert(position.y >= area.y + 8, "top edge remains inside the work area");
  assert(position.x + SIZE.width <= area.x + area.width - 8, "right edge remains reachable");
  assert(position.y + SIZE.height <= area.y + area.height - 8, "bottom edge remains reachable");
});
const screenArea = { x: 0, y: 0, width: 1920, height: 1040 };
const trayAnchor = { x: 1830, y: 1040, width: 24, height: 40 };
test("a mini player the user dragged stays where they left it", () => {
  assert.deepEqual(place({ area: screenArea, anchor: trayAnchor, placed: { x: 300, y: 200 } }), { x: 300, y: 200 });
  assert.notDeepEqual(place({ area: screenArea, anchor: trayAnchor }), { x: 300, y: 200 }, "until then it opens by the tray icon");
});
test("a dragged mini player is pulled back when its screen is gone or it hangs off the edge", () => {
  assert.deepEqual(place({ area: screenArea, anchor: trayAnchor, placed: { x: 2600, y: -300 } }), { x: 1920 - SIZE.width, y: 0 });
  assert.deepEqual(place({ area: screenArea, anchor: trayAnchor, placed: { x: -50, y: 1000 } }), { x: 0, y: 1040 - SIZE.height });
});
test("a mini player docked flush to a screen edge is not nudged inward", () => {
  for (const placed of [{ x: 0, y: 1040 - SIZE.height }, { x: 1920 - SIZE.width, y: 0 }, { x: 0, y: 0 }]) {
    assert.deepEqual(place({ area: screenArea, anchor: trayAnchor, placed }), placed);
  }
  const leftScreen = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(place({ area: leftScreen, anchor: trayAnchor, placed: { x: -1920, y: 300 } }), { x: -1920, y: 300 }, "also on a screen with negative coordinates");
});
