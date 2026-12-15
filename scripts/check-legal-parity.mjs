import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PRODUCT_NOTIFICATIONS } from "../src/utils/accountNotifications.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const UPDATED = "December 15, 2026";

test("privacy and terms credit the catalog sources and their licences", () => {
  for (const file of ["src/app/privacy/page.jsx", "src/app/terms/page.jsx"]) {
    const page = read(file);
    assert.match(page, new RegExp(`Last updated: ${UPDATED}`), `${file} date`);
    assert.match(page, /MusicBrainz,\s+ListenBrainz, AcousticBrainz, Wikidata and Discogs|MusicBrainz, ListenBrainz, AcousticBrainz, Wikidata and Discogs/, file);
    assert.match(page, /href="https:\/\/metabrainz\.org"/, `${file} links MetaBrainz`);
    assert.match(page, /href="https:\/\/creativecommons\.org\/licenses\/by-nc-sa\/3\.0\/">CC BY-NC-SA 3\.0</, `${file} links the licence`);
  }
});

test("the privacy page matches what the app keeps", () => {
  const privacy = read("src/app/privacy/page.jsx");
  assert.match(privacy, /up\s+to 400 days after you last open it/);
  assert.match(privacy, /saved Jams, and playlists you own/, "deletion removes saved Jams");
  assert.match(privacy, /for up to 30 days\. Signing out\s+or deleting your account clears it\./);
  assert.match(privacy, /kept separately for each account and for guests/);
  assert.match(privacy, /we refresh\s+or delete that information within 30 days/);
  assert.match(privacy, /keyed hashes of IP\s+addresses or account identifiers/);
  assert.doesNotMatch(privacy, /connect(s)? Discord|Discord connection/, "no Discord sign-in any more");
});

test("the terms describe the updater as it behaves", () => {
  const terms = read("src/app/terms/page.jsx");
  const updater = read("desktop/src/updater.mjs");
  assert.match(updater, /autoUpdater\.autoDownload = true;/);
  assert.match(updater, /autoUpdater\.autoInstallOnAppQuit = store\.get\("autoUpdate"\) !== false;/);
  assert.match(terms, /installs them the next time you\s+quit it unless you turn automatic updates off/);
  assert.match(terms, /send song requests in bulk, automate them/);
});

test("the in-app notice announces this policy version", () => {
  const notice = PRODUCT_NOTIFICATIONS.find((item) => item.href === "/privacy");
  assert.equal(notice.createdAt.slice(0, 10), "2026-12-15");
});
