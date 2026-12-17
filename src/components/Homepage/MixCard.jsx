"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useDispatch } from "react-redux";
import { toast } from "react-hot-toast";
import Image from "next/image";
import logo from "@/assets/HayKasa-logo-removebg.png";
import { youtubeThumb } from "@/utils/imageOptimize";
import { Play as BsPlayFill } from "lucide-react";
import { requestJson } from "@/services/http";
import { playHomeTracks } from "@/utils/playHome";
import { discoveryPlaylistHref } from "@/utils/discoveryPlaylist.mjs";
import { toUserError } from "@/utils/userError";
import useAccountScope from "@/hooks/useAccountScope";
import usePlaybackRequest from "@/hooks/usePlaybackRequest";

export default function MixCard({ mix }) {
  const scope = useAccountScope();
  return <AccountMixCard key={`${scope.key}:${mix.playlistId}:${mix.title}`} mix={mix} />;
}

function AccountMixCard({ mix }) {
  const dispatch = useDispatch();
  const { begin, scope } = usePlaybackRequest();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  const playMix = async (event) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    if (pending.current) return;
    const current = begin();
    if (!current) return;
    pending.current = true;
    setBusy(true);
    try {
      let tracks = mix.tracks;
      if (!tracks?.length) {
        const data = await requestJson(`/api/youtube-playlist?id=${encodeURIComponent(mix.playlistId)}`, {
          fallbackCode: "PLAYBACK_ERROR",
          fallbackTitle: "Playlist unavailable",
          fallbackMessage: "We couldn’t load this playlist. Please try again.",
        });
        tracks = data?.tracks;
      }

      if (!current()) return;
      const playable = Array.isArray(tracks) ? tracks : [];
      if (!playable.length) {
        toast.error("This playlist has no songs that can play right now.");
        return;
      }

      playHomeTracks(
        dispatch,
        playable.map((track) => ({
          ...track,
          seedQuery: track.seedQuery || mix.title,
          genre: track.genre || mix.title,
        })),
        0,
        {
          queueMode: "collection",
          autoExtend: true,
          playlistId: mix.playlistId,
          playlistName: mix.title,
          context: {
            type: "playlist",
            id: String(mix.playlistId),
            name: mix.title || "Playlist",
          },
        },
      );
    } catch (error) {
      if (current()) toast.error(toUserError(error).message);
    } finally {
      pending.current = false;
      if (scope.isCurrentView()) setBusy(false);
    }
  };

  return (
    <div
      className="home-mix group w-full text-left"
      data-home-playlist={`youtube:${mix.playlistId}`}
    >
      <Link
        href={discoveryPlaylistHref(mix)}
        aria-label={`Open playlist ${mix.title}`}
        className="absolute inset-0 z-[3] rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
      />
      {mix.thumbnail && <span aria-hidden="true" className="mix-cover" style={{ backgroundImage: `url(${JSON.stringify(youtubeThumb(mix.thumbnail, "hq"))})` }} />}
      <span className="mix-signature" aria-hidden="true"><Image src={logo} alt="" unoptimized width={20} height={20} /> HeyKasa</span>
      <span className="home-mix-title"><span className="line-clamp-2">{mix.title}</span></span>
      <button
        type="button"
        onClick={playMix}
        disabled={busy}
        aria-label={`Play ${mix.title}`}
        className="play-fab is-on !z-[4] disabled:opacity-50"
      >
        <BsPlayFill size="1em" fill="currentColor" aria-hidden="true" className="text-xl" />
      </button>
    </div>
  );
}
