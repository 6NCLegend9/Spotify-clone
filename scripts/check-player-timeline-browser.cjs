// The song progress slider in real Chromium: a drag seeks once on release, each arrow key seeks once.
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const entry = `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import PlayerTimeline from "./src/components/MusicPlayer/PlayerTimeline";
    window.seeks = [];
    function Host() {
      const [position, setPosition] = useState(30);
      return <PlayerTimeline position={position} duration={200} onSeek={(value) => { window.seeks.push(value); setPosition(value); }} />;
    }
    createRoot(document.getElementById("root")).render(<Host />);
  `;
  const { outputFiles } = await esbuild.build({
    stdin: { contents: entry, loader: 'jsx', resolveDir: root }, bundle: true, write: false, format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }, alias: { '@': path.join(root, 'src') },
    plugins: [{ name: 'css-modules', setup(build) {
      build.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: 'export default new Proxy({}, { get: (_, key) => String(key) });', loader: 'js' }));
    } }],
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><style>input{width:400px;margin:0;padding:0}</style><div id="root"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const slider = page.getByRole('slider', { name: 'Song progress' });
    await slider.waitFor();
    assert.equal(await slider.getAttribute('aria-valuetext'), '0:30 of 3:20');

    const box = await slider.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.15, y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1) await page.mouse.move(box.x + box.width * (0.15 + step * 0.05), y);
    assert.deepEqual(await page.evaluate(() => window.seeks), [], 'no seek while dragging');
    assert.notEqual(await slider.getAttribute('aria-valuetext'), '0:30 of 3:20', 'the shown time follows the drag');
    await page.mouse.up();
    const seeks = await page.evaluate(() => window.seeks);
    assert.equal(seeks.length, 1, 'one seek on release: ' + JSON.stringify(seeks));
    assert.ok(Math.abs(seeks[0] - 130) <= 3, 'released near 65%: ' + seeks[0]);

    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const keyed = await page.evaluate(() => window.seeks.slice(1));
    assert.deepEqual(keyed, [seeks[0] + 1, seeks[0] + 2], 'each arrow press seeks once, at once');

    // A right-click's menu can swallow pointerup: the slider must not stay in drag mode, or keys stop seeking.
    await page.mouse.move(box.x + box.width * 0.5, y);
    await page.mouse.down({ button: 'right' });
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await page.evaluate(() => window.seeks.slice(3)), [seeks[0] + 3], 'keys still seek after a right-button press');
    await page.mouse.up({ button: 'right' });
    assert.equal((await page.evaluate(() => window.seeks)).length, 4, 'releasing the right button does not seek');

    // Losing pointer capture mid-drag (the browser took the pointer) ends the drag without seeking.
    await page.mouse.move(box.x + box.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, y);
    await slider.evaluate((node) => node.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 })));
    await page.mouse.up();
    assert.equal((await page.evaluate(() => window.seeks)).length, 4, 'no seek after capture was lost');
    await slider.focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal((await page.evaluate(() => window.seeks)).length, 5, 'keys seek again after a lost capture');
    assert.equal(await slider.getAttribute('aria-valuetext').then((text) => text.split(' of ')[0]), await page.evaluate(() => { const v = window.seeks.at(-1); return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`; }), 'the shown time is the seeked time, not a stale drag');
    console.log('player timeline: ok');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
