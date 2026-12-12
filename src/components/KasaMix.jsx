"use client";

import { useEffect, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Play, RefreshCw } from "lucide-react";
import AccessNotice from "@/components/StatusScreen/AccessNotice";
import FeatureIcon from "@/components/FeatureIcon";
import MediaImage from "@/components/MediaImage";
import UserMessage from "@/components/UserMessage";
import useAccountScope from "@/hooks/useAccountScope";
import { updateSetting } from "@/redux/features/settingsSlice";
import { requestJson } from "@/services/http";
import { getFavouriteLibrary, hydrateYouTubeTracks } from "@/services/libraryApi";
import { MAX_DISCOVERY_SEEN } from "@/utils/homeDiscovery.mjs";
import { buildKasaMix, mixArtistChoices } from "@/utils/kasaMix.mjs";
import { playHomeTracks } from "@/utils/playHome";
import { cleanArtist, cleanTitle } from "@/utils/text";
import { toUserError } from "@/utils/userError";

// Recommendations change on every request, so the day's new picks are kept on this device:
// the mix stays the same all day and changes only when the listener asks for a new one.
const FRESH_KEY = "HayKasa-kasa-mix-picks-v1";
const today = () => new Date().toISOString().slice(0, 10);
function readFreshPicks(owner) {
  try {
    const saved = JSON.parse(localStorage.getItem(FRESH_KEY) || "null");
    return saved?.owner === owner && saved.day === today() && Array.isArray(saved.tracks) ? saved : null;
  } catch { return null; }
}
function saveFreshPicks(owner, tracks, seed) {
  try { localStorage.setItem(FRESH_KEY, JSON.stringify({ owner, day: today(), seed, tracks: tracks.slice(0, 200) })); } catch { /* storage full or blocked: the mix still works, it just isn't kept */ }
}

// One recommendations reply holds about 24 new songs, fewer than "More new music" or a
// 100-song mix needs, so ask again (skipping the ones already picked) up to twice.
const FRESH_TARGET = 75;
async function loadFreshPicks() {
  const picks = new Map();
  for (let round = 0; round < 3 && picks.size < FRESH_TARGET; round += 1) {
    const seen = [...picks.keys()].slice(-MAX_DISCOVERY_SEEN).join(",");
    const reply = await requestJson(`/api/recommendations${seen ? `?seen=${encodeURIComponent(seen)}` : ""}`);
    const sections = reply?.sections || {};
    const before = picks.size;
    for (const track of [...(sections.forYou?.tracks || []), ...(sections.explore?.tracks || [])]) if (track?.id && !picks.has(track.id)) picks.set(track.id, track);
    if (picks.size === before) break;
  }
  return [...picks.values()];
}

const BLENDS = [["familiar", "More of what you know"], ["balanced", "Balanced"], ["new", "More new music"]];

export default function KasaMix() {
  const scope = useAccountScope();
  if (scope.status === "loading") return <main className="page text-white"><p role="status" className="py-8">Loading your mix…</p></main>;
  if (scope.status !== "authenticated") return <main className="page text-white"><AccessNotice as="section" title="Log in for your Kasa Mix" message="Kasa Mix is made from your likes and listening, so it needs your account. Log in, or sign up for free." /></main>;
  return <AccountMix key={scope.key} scope={scope} />;
}

function AccountMix({ scope }) {
  const dispatch = useDispatch();
  const settings = useSelector((state) => state.settings);
  const [sources, setSources] = useState(null);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const blend = settings.kasaMixBlend || "balanced";
  const length = settings.kasaMixLength || 50;
  const skipArtists = useMemo(() => settings.kasaMixSkipArtists || [], [settings.kasaMixSkipArtists]);

  useEffect(() => {
    let active = true;
    setError(null); setSources(null);
    void (async () => {
      try {
        const saved = refresh ? null : readFreshPicks(scope.owner);
        const [library, history, fresh] = await Promise.all([
          getFavouriteLibrary().catch(() => ({ favourites: [] })),
          requestJson("/api/history").catch(() => ({ data: [] })),
          saved ? saved.tracks : loadFreshPicks(),
        ]);
        const liked = await hydrateYouTubeTracks(library.favourites.slice(-150)).catch(() => []);
        if (!active || !scope.isCurrent()) return;
        const seed = saved?.seed || `${today()}:${refresh ? Date.now() : 0}`;
        if (!saved) saveFreshPicks(scope.owner, fresh, seed);
        setSources({
          familiar: [...liked, ...(Array.isArray(history?.data) ? history.data : [])],
          fresh,
          seed,
        });
      } catch (caught) { if (active && scope.isCurrent()) setError(toUserError(caught)); }
    })();
    return () => { active = false; };
  }, [retry, refresh, scope]);

  const save = async (changes) => {
    if (saving || !scope.isCurrent()) return;
    setSaving(true); setError(null);
    const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, settings[key]]));
    for (const [key, value] of Object.entries(changes)) dispatch(updateSetting({ key, value }));
    try { await requestJson("/api/settings", { method: "PUT", body: { settings: changes } }); }
    catch (caught) {
      if (!scope.isCurrent()) return;
      for (const [key, value] of Object.entries(previous)) dispatch(updateSetting({ key, value }));
      setError(toUserError(caught));
    } finally { if (scope.isCurrent()) setSaving(false); }
  };

  const mix = useMemo(() => sources ? buildKasaMix({ ...sources, blend, length, skipArtists }) : [],
    [sources, blend, length, skipArtists]);
  const artists = useMemo(() => sources ? [...new Set([...mixArtistChoices(sources.familiar), ...skipArtists])] : [], [sources, skipArtists]);
  const toggleArtist = (name) => save({ kasaMixSkipArtists: skipArtists.includes(name) ? skipArtists.filter((item) => item !== name) : [...skipArtists, name].slice(0, 20) });

  return <main className="page text-white">
    <header className="page-hero flex flex-wrap items-end justify-start gap-5">
      <span className="grid h-28 w-28 shrink-0 place-items-center rounded-xl bg-[#071328] text-[#3CC8D8] shadow-lg" aria-hidden="true"><FeatureIcon name="kasa-mix" size={64} /></span>
      <div className="min-w-0">
        <p className="eyebrow">Made for you</p>
        <h1 className="mt-2 text-4xl font-bold">Kasa Mix</h1>
        <p className="mt-2 max-w-xl text-sm text-[var(--muted)]">Songs you love and new ones picked for you. It stays the same all day; make a new one whenever you like.</p>
      </div>
    </header>

    <section aria-label="Tune your mix" className="mt-6 space-y-5 rounded-xl bg-[var(--navy-raised)] p-5">
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">Mix</legend>
        <div className="flex flex-wrap gap-2">{BLENDS.map(([value, label]) => <button key={value} type="button" aria-pressed={blend === value} disabled={saving} onClick={() => save({ kasaMixBlend: value })} className={`home-chip ${blend === value ? "is-active" : ""}`}>{label}</button>)}</div>
      </fieldset>
      <label className="flex flex-wrap items-center gap-3 text-sm font-semibold">Length
        <select value={length} disabled={saving} onChange={(event) => save({ kasaMixLength: Number(event.target.value) })} className="field min-h-11">
          {[25, 50, 100].map((value) => <option key={value} value={value}>{value} songs</option>)}
        </select>
      </label>
      {artists.length > 0 && <fieldset>
        <legend className="mb-2 text-sm font-semibold">Leave out</legend>
        <div className="flex flex-wrap gap-2">{artists.map((name) => <button key={name} type="button" aria-pressed={skipArtists.includes(name)} disabled={saving} onClick={() => toggleArtist(name)} className={`home-chip ${skipArtists.includes(name) ? "is-active" : ""}`}>{cleanArtist(name)}</button>)}</div>
      </fieldset>}
    </section>

    {error && <div className="mt-4"><UserMessage title={error.title} message={error.message} onRetry={() => setRetry((value) => value + 1)} /></div>}
    {!sources && !error && <p role="status" className="py-8">Making your mix…</p>}
    {sources && !mix.length && <p role="status" className="py-8 text-[var(--muted)]">Like a few songs or play some music, and your Kasa Mix will fill up.</p>}

    {mix.length > 0 && <>
      <div className="mt-6 flex flex-wrap gap-2">
        <button type="button" onClick={() => playHomeTracks(dispatch, mix, 0, { playlistName: "Kasa Mix" })} className="btn-primary"><Play size="1em" aria-hidden="true" /> Play</button>
        <button type="button" onClick={() => setRefresh((value) => value + 1)} className="btn-ghost"><RefreshCw size="1em" aria-hidden="true" /> New mix</button>
      </div>
      <ol className="mt-6 space-y-1" aria-label="Songs in your Kasa Mix">{mix.map((track, index) => <li key={track.id}>
        <button type="button" onClick={() => playHomeTracks(dispatch, mix, index, { playlistName: "Kasa Mix" })} aria-label={`Play ${cleanTitle(track.title)}`} className="flex w-full min-w-0 items-center gap-3 rounded-lg p-2 text-left hover:bg-white/5">
          <MediaImage src={track.thumbnail} size="mq" alt="" className="h-12 w-12 shrink-0 rounded object-cover" />
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{cleanTitle(track.title)}</span><span className="block truncate text-xs text-[var(--muted)]">{cleanArtist(track.channel)}</span></span>
          {track.mixReason === "new" && <span className="shrink-0 rounded-full border border-[#3CC8D8]/50 px-2 py-0.5 text-xs text-[#3CC8D8]">New to you</span>}
        </button>
      </li>)}</ol>
    </>}
  </main>;
}
