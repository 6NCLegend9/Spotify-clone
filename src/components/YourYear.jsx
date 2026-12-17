"use client";

import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { Play, Share2 } from "lucide-react";
import AccessNotice from "@/components/StatusScreen/AccessNotice";
import MediaImage from "@/components/MediaImage";
import ShareCardDialog from "@/components/ShareCardDialog";
import UserMessage from "@/components/UserMessage";
import useAccountScope from "@/hooks/useAccountScope";
import { updateSetting } from "@/redux/features/settingsSlice";
import { requestJson } from "@/services/http";
import { hydrateYouTubeTracks } from "@/services/libraryApi";
import { playHomeTracks } from "@/utils/playHome";
import { SITE_URL } from "@/utils/siteConfig";
import { cleanArtist, cleanTitle } from "@/utils/text";
import { toUserError } from "@/utils/userError";
import { topArtists } from "@/utils/yourYear.mjs";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default function YourYear() {
  const scope = useAccountScope();
  if (scope.status === "loading") return <main className="page text-white"><p role="status" className="py-8">Loading your year…</p></main>;
  if (scope.status !== "authenticated") return <main className="page text-white"><AccessNotice as="section" title="Log in to see your year" message="Your Year is made from your own listening, so it needs your account. Log in, or sign up for free." /></main>;
  return <AccountYear key={scope.key} scope={scope} />;
}

function AccountYear({ scope }) {
  const dispatch = useDispatch();
  const [year, setYear] = useState(new Date().getUTCFullYear());
  const [report, setReport] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setError(null); setReport(null); setTracks([]);
    void (async () => {
      try {
        const response = await requestJson(`/api/your-year?year=${year}`, { signal: controller.signal });
        if (!active || !scope.isCurrent()) return;
        setReport(response);
        const ids = (response.data?.topTracks || []).map((track) => track.id);
        const metadata = ids.length ? await hydrateYouTubeTracks(ids).catch(() => []) : [];
        if (active && scope.isCurrent()) setTracks(metadata);
      } catch (caught) { if (active && scope.isCurrent()) setError(toUserError(caught)); }
    })();
    return () => { active = false; controller.abort(); };
  }, [year, retry, scope]);

  const turnOn = async () => {
    if (pending) return;
    setPending(true); setError(null);
    try {
      await requestJson("/api/settings", { method: "PUT", body: { settings: { listeningInsights: true } } });
      if (!scope.isCurrent()) return;
      dispatch(updateSetting({ key: "listeningInsights", value: true }));
      setRetry((value) => value + 1);
    } catch (caught) { if (scope.isCurrent()) setError(toUserError(caught)); }
    finally { if (scope.isCurrent()) setPending(false); }
  };

  const data = report?.data;
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const top = (data?.topTracks || []).map((entry) => ({ ...entry, track: byId.get(entry.id) })).filter((entry) => entry.track);
  const artists = topArtists(data?.topTracks, tracks);
  const peak = Math.max(1, ...(data?.months || [0]));
  const thisYear = new Date().getUTCFullYear();

  return <main className="page text-white">
    <header className="page-hero flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <p className="eyebrow">Your listening</p>
        <h1 className="mt-2 text-4xl font-bold">Your Year {year}</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">Made only from your own listening on HeyKasa. Private sessions aren’t counted.</p>
      </div>
      {report?.years?.includes(thisYear - 1) && <div className="flex gap-2" role="group" aria-label="Choose a year">
        {[thisYear - 1, thisYear].map((value) => <button key={value} type="button" aria-pressed={year === value} onClick={() => setYear(value)} className={`home-chip ${year === value ? "is-active" : ""}`}>{value}</button>)}
      </div>}
    </header>

    {error && <UserMessage title={error.title} message={error.message} onRetry={() => setRetry((value) => value + 1)} />}
    {!report && !error && <p role="status" className="py-8">Loading your year…</p>}

    {report && !report.enabled && <section className="mt-6 max-w-xl rounded-xl bg-[var(--navy-raised)] p-6">
      <h2 className="text-xl font-bold">Turn on listening insights to start your year</h2>
      <p className="mt-2 text-sm leading-6 text-[var(--muted)]">Your Year counts the songs you play while listening insights are on. It’s saved to your account only, and turning insights off deletes it.</p>
      <button type="button" onClick={turnOn} disabled={pending} className="btn-primary mt-5">{pending ? "Turning on…" : "Turn on listening insights"}</button>
    </section>}

    {report?.enabled && data && data.plays === 0 && <p role="status" className="py-8 text-[var(--muted)]">Nothing counted for {year} yet. Play some songs and come back.</p>}

    {report?.enabled && data?.plays > 0 && <>
      <dl className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl bg-[var(--navy-raised)] p-5"><dt className="text-sm text-[var(--muted)]">Minutes listened</dt><dd className="mt-2 text-4xl font-bold tabular-nums text-[#3CC8D8]">{data.minutes.toLocaleString()}</dd></div>
        <div className="rounded-xl bg-[var(--navy-raised)] p-5"><dt className="text-sm text-[var(--muted)]">Different songs</dt><dd className="mt-2 text-4xl font-bold tabular-nums">{data.songs.toLocaleString()}</dd></div>
        <div className="rounded-xl bg-[var(--navy-raised)] p-5"><dt className="text-sm text-[var(--muted)]">Busiest month</dt><dd className="mt-2 text-4xl font-bold">{data.busiestMonth === null ? "—" : MONTHS[data.busiestMonth]}</dd></div>
      </dl>

      <div className="mt-6 flex flex-wrap gap-2">
        {top.length > 0 && <button type="button" onClick={() => playHomeTracks(dispatch, top.map((entry) => entry.track), 0, { playlistName: `Your top songs ${year}` })} className="btn-primary"><Play size="1em" aria-hidden="true" /> Play your top songs</button>}
        {top.length > 0 && <button type="button" onClick={() => setSharing(true)} className="btn-ghost"><Share2 size="1em" aria-hidden="true" /> Share</button>}
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <section aria-labelledby="top-songs">
          <h2 id="top-songs" className="mb-3 text-xl font-bold">Top songs</h2>
          {!top.length && <p role="status" className="text-sm text-[var(--muted)]">Loading song details…</p>}
          <ol className="space-y-1">{top.slice(0, 5).map((entry, index) => <li key={entry.id}>
            <button type="button" onClick={() => playHomeTracks(dispatch, top.map((item) => item.track), index)} aria-label={`Play ${cleanTitle(entry.track.title)}`} className="flex w-full min-w-0 items-center gap-3 rounded-lg p-2 text-left hover:bg-white/5">
              <span className="w-6 shrink-0 text-right font-bold tabular-nums text-[var(--muted)]">{index + 1}</span>
              <MediaImage src={entry.track.thumbnail} size="mq" alt="" className="h-12 w-12 shrink-0 rounded object-cover" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{cleanTitle(entry.track.title)}</span><span className="block truncate text-xs text-[var(--muted)]">{cleanArtist(entry.track.channel)}</span></span>
              <span className="shrink-0 text-xs tabular-nums text-[var(--muted)]">{entry.minutes} min</span>
            </button>
          </li>)}</ol>
        </section>
        <section aria-labelledby="top-artists">
          <h2 id="top-artists" className="mb-3 text-xl font-bold">Top artists</h2>
          <ol className="space-y-1">{artists.map((artist, index) => <li key={artist.name} className="flex min-w-0 items-center gap-3 rounded-lg p-2">
            <span className="w-6 shrink-0 text-right font-bold tabular-nums text-[var(--muted)]">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{cleanArtist(artist.name)}</span>
            <span className="shrink-0 text-xs tabular-nums text-[var(--muted)]">{artist.minutes} min</span>
          </li>)}</ol>
        </section>
      </div>

      <section aria-labelledby="by-month" className="mt-10">
        <h2 id="by-month" className="mb-4 text-xl font-bold">Minutes by month</h2>
        <ol className="flex h-40 items-end gap-1 sm:gap-2">{data.months.map((minutes, index) => <li key={MONTHS[index]} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="w-full rounded-t bg-[#3CC8D8]" style={{ height: `${Math.max(minutes ? 4 : 0, (minutes / peak) * 100)}%`, opacity: index === data.busiestMonth ? 1 : 0.55 }} title={`${MONTHS[index]}: ${minutes} minutes`} />
          <span className="text-[10px] text-[var(--muted)]" aria-hidden="true">{MONTHS[index].slice(0, 1)}</span>
          <span className="sr-only">{MONTHS[index]}: {minutes} minutes</span>
        </li>)}</ol>
      </section>
    </>}

    {top[0] && <ShareCardDialog open={sharing} onClose={() => setSharing(false)} title={`My ${year} on HeyKasa`}
      subtitle={`${data.minutes.toLocaleString()} minutes · Top song: ${cleanTitle(top[0].track.title)}`} image={top[0].track.thumbnail}
      url={`${SITE_URL}/your-year`} fileName={`heykasa-year-${year}`} />}
  </main>;
}
