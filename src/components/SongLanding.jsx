"use client";

import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { Play as FiPlay } from "lucide-react";
import StatusScreen from "@/components/StatusScreen/StatusScreen";
import { hydrateYouTubeTracks } from "@/services/libraryApi";
import { playHomeTracks } from "@/utils/playHome";
import { statusPage } from "@/utils/statusPages.mjs";
import { cleanArtist, cleanTitle } from "@/utils/text";

export default function SongLanding({ id }) {
  const dispatch = useDispatch();
  const [track, setTrack] = useState(null);
  const [state, setState] = useState("loading");

  useEffect(() => {
    let cancelled = false;
    hydrateYouTubeTracks([id], { retainUnavailable: true })
      .then((tracks) => {
        if (cancelled) return;
        const result = tracks.find((item) => item.id === id);
        const found = result && !result.unavailable ? result : null;
        setTrack(found);
        setState(found ? "ready" : result?.metadataPending ? "error" : "missing");
      })
      .catch(() => { if (!cancelled) setState("error"); });
    return () => { cancelled = true; };
  }, [id]);

  if (state === "missing") {
    return <StatusScreen {...statusPage(404)} title="This song isn’t available" message="It may have been removed by its uploader, or it can’t be played in your country." />;
  }
  // Details that didn't load (request failed or skipped for now) are not a removed song.
  if (state === "error") return <StatusScreen {...statusPage(503)} title="Song details didn’t load" message="We couldn’t load this song’s details right now. Try again in a minute." />;
  const title = cleanTitle(track?.title || "");
  return (
    <main className="page text-white">
      <section className="flex flex-col gap-6 py-8 sm:flex-row sm:items-end" aria-busy={state === "loading"}>
        <div className="aspect-square w-full max-w-[18rem] overflow-hidden rounded-lg bg-[var(--navy-raised)] shadow-2xl">
          {track?.thumbnail ? <img src={track.thumbnail} alt="" className="h-full w-full object-cover" /> : null}
        </div>
        <div className="min-w-0">
          <p className="text-sm text-[var(--muted)]">Song</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-5xl">{state === "loading" ? "Loading song…" : title}</h1>
          {track ? <p className="mt-3 text-[var(--muted)]">{cleanArtist(track.channel)}</p> : null}
          <button type="button" disabled={!track} onClick={() => playHomeTracks(dispatch, [track], 0)} className="btn-primary mt-6">
            <FiPlay size="1em" fill="currentColor" aria-hidden="true" /> Play
          </button>
        </div>
      </section>
    </main>
  );
}
