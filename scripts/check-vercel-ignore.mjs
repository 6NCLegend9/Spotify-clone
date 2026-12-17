// Vercel skips a preview build when a push touches nothing the website serves.
// Run: node --test scripts/check-vercel-ignore.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { isNonRuntimeVercelPath, shouldIgnoreVercelBuild } from "./vercel-ignore-build.mjs";

const base = { branch: "feat/pr42-ytdlp-migration", previousSha: "a", currentSha: "b" };

test("pushes that only touch native apps, tests, docs, workflows or the media worker skip the preview build", () => {
  for (const file of ["android/phone/src/main/java/app/heykasa/phone/Player.kt", "ios/HeyKasa/UI/Home.swift", "media-service/app/iphone.py",
    "scripts/check-catalog.mjs", "docs/qa/search/browser.cjs", ".github/workflows/ci.yml", "desktop/src/main.mjs", "readme.md", ".gitignore"]) {
    assert.equal(isNonRuntimeVercelPath(file), true, file);
  }
  assert.equal(shouldIgnoreVercelBuild({ ...base, changedFiles: ["ios/README.md", "android/phone/build.gradle"] }), true);
});

test("anything the website serves still builds, and production always builds", () => {
  for (const file of ["src/app/page.jsx", "public/manifest.json", "next.config.js", "package.json", "vercel.json", "src/sw.js"]) {
    assert.equal(isNonRuntimeVercelPath(file), false, file);
  }
  assert.equal(shouldIgnoreVercelBuild({ ...base, changedFiles: ["ios/README.md", "src/app/page.jsx"] }), false);
  assert.equal(shouldIgnoreVercelBuild({ ...base, branch: "main", changedFiles: ["docs/x.md"] }), false);
  assert.equal(shouldIgnoreVercelBuild({ ...base, changedFiles: [] }), false, "unknown change set builds");
});
