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
  assert.match(privacy, /keyed, one-way\s+marker of the songs you finished this week; it expires within two weeks and is deleted with your account\s+or when you turn listening insights off\./);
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

test("web matches the phones' Song | Video switch, mini player and tab bar", () => {
  const media = read("src/components/MusicPlayer/MediaPresentation.tsx");
  assert.match(media, /role="radiogroup" aria-label="Show"/);
  assert.match(media, /role="radio" data-mode=\{name\}\s+aria-checked=\{video === value\} tabIndex=\{video === value \? 0 : -1\} onClick=\{\(\) => persistVideoMode\(value\)\}/, "roving tabindex, same persisted state");
  assert.match(media, /\["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"\]/);
  assert.match(read("src/components/MusicPlayer/mediaPresentation.module.css"), /\.modeSwitch button \{ width: 81px; height: 44px; padding: 3px 0; background-clip: content-box;/, "44px tap target, 38px lit pill");
  const dock = read("src/components/MusicPlayer/PlayerDock.tsx");
  assert.match(dock, /<div className=\{styles\.mobile\}>\s*<div className=\{styles\.mobileFavourite\}>\{props\.favourite\}<\/div>/, "heart first in the phone row");
  assert.match(dock, /dy < -28[\s\S]*Math\.abs\(dx\) > 58/, "swipe thresholds from NowPlaying.kt");
  const dockCss = read("src/components/MusicPlayer/playerDock.module.css");
  // The heart leaves the phone row under 430px so the title keeps room; Remote stays (owner's call).
  assert.match(dockCss, /@media \(max-width: 429px\) \{ \.mobileFavourite \{ display: none; \} \}/);
  assert.match(dockCss, /@media \(max-width: 359px\) \{ \.mobilePrevious \{ display: none; \} \}/);
  assert.doesNotMatch(dockCss, /mobileRemote[^{]*\{[^}]*display: none/, "Remote stays in the phone row");
  const css = read("src/app/globals.css");
  assert.match(css, /\.app-tab \{[^}]*min-height: 55px;[^}]*font-size: 11px;\s*font-weight: 700;\s*color: var\(--muted\);/);
  assert.doesNotMatch(read("src/components/Layout/MobileTabBar.jsx"), /size=\{26\}/);
});

test("the newest screens follow the user's accent", () => {
  for (const file of ["src/components/LocalFiles/LocalFilesView.jsx", "src/components/Equalizer/EqualizerPanel.jsx", "src/components/SongRequestButton.jsx"]) {
    assert.doesNotMatch(read(file), /#[0-9a-fA-F]{6}\b/, `${file} uses tokens`);
  }
  assert.match(read("src/components/SongRequestButton.jsx"), /<EmptyState[\s\S]*secondaryLabel="Browse music"/);
});
