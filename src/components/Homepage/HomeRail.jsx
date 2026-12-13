"use client";

import { useEffect, useRef, useState } from "react";
import ContextMenuTarget from "@/components/ContextMenuTarget";
import Link from "next/link";
import { useDispatch } from "react-redux";
import { ChevronLeft, ChevronRight, Play as BsPlayFill } from "lucide-react";
import MediaImage from "@/components/MediaImage";
import AddToQueueButton from "@/components/AddToQueueButton";
import ArtistNameLink from "@/components/ArtistNameLink";
import MixCard from "./MixCard";
import { playHomeTracks } from "@/utils/playHome";
import { cleanTitle } from "@/utils/text";
import useHorizontalRail from "@/hooks/useHorizontalRail";
import { canonicalSongIdentity } from "@/utils/songIdentity.mjs";

export function HomeRail({ title, children, seeAllHref }) {
  const railRef = useRef(null);
  useHorizontalRail(railRef);
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const update = () => {
      const start = rail.scrollLeft <= 1;
      const end = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 1;
      setEdges(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    if (rail.firstElementChild) observer.observe(rail.firstElementChild);
    rail.addEventListener("scroll", update);
    return () => {
      rail.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [children?.length]);
  const page = direction => {
    const rail = railRef.current;
    const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
    const stride = rail.firstElementChild.getBoundingClientRect().width + gap;
    const count = Math.max(1, Math.floor((rail.clientWidth + gap + 1) / stride));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rail.scrollBy({ left: stride * count * direction, behavior: reduced ? "instant" : "smooth" });
  };
  if (!children) return null;
  return (
    <section className="home-rail-wrap">
      {title ? (
        <div className="home-rail-heading">
          {seeAllHref ? (
            <h2 className="home-rail-title">
              <Link href={seeAllHref} className="home-rail-title-link">{title}</Link>
            </h2>
          ) : (
            <h2 className="home-rail-title">{title}</h2>
          )}
          {seeAllHref ? (
            <Link href={seeAllHref} className="home-rail-all">Show all</Link>
          ) : null}
          {(!edges.start || !edges.end) && <div className="rail-paging">
            <button type="button" aria-label={"Previous in " + title} disabled={edges.start} onClick={() => page(-1)}><ChevronLeft size={18} /></button>
            <button type="button" aria-label={"Next in " + title} disabled={edges.end} onClick={() => page(1)}><ChevronRight size={18} /></button>
          </div>}
        </div>
      ) : null}
      <div
        ref={railRef}
        className="home-rail"
        tabIndex={0}
        role="region"
        aria-label={title ? `${title} carousel` : "Carousel"}
      >
        {children}
      </div>
    </section>
  );
}

export function HomeSquareCard({ video, queue }) {
  const dispatch = useDispatch();
  if (!video?.id) return null;
  const title = cleanTitle(video.title || video.name, "Track");
  const cover =
    video.thumbnail ||
    video.image?.[2]?.url ||
    video.image?.[1]?.url ||
    video.image?.[0]?.url ||
    "";

  const list = queue?.length ? queue : [video];
  const index = list.findIndex((item) => item?.id === video.id);
  const play = () => playHomeTracks(dispatch, list, index >= 0 ? index : 0);

  return (
    <ContextMenuTarget className="home-shelf-card group relative w-full text-left">
      <button type="button" onClick={play} aria-label={`Play ${title}`} className="block w-full text-left">
        <span className="home-square">
          <MediaImage src={cover} size="hq" alt="" className="h-full w-full object-cover" />
          <span className="home-square-play pointer-fine-only-grid">
            <BsPlayFill size="1em" fill="currentColor" aria-hidden="true" className="text-xl" />
          </span>
        </span>
        <span className="home-shelf-title">{title}</span>
        {video.kicker ? <span className="home-shelf-kicker">{video.kicker}</span> : null}
      </button>
      <ArtistNameLink track={video} className="home-shelf-subtitle" />
      <AddToQueueButton track={video} className="pointer-hover-action absolute right-1 top-1 z-20 rounded-full bg-[var(--navy-deep)]/90" />
    </ContextMenuTarget>
  );
}

export function MixRail({ title, mixes, seeAllHref }) {
  if (!mixes?.length) return null;
  return (
    <HomeRail title={title} seeAllHref={seeAllHref}>
      {mixes.map((mix) => (
        <div key={mix.id} className="home-rail-card mix-tile">
          <div className="home-shelf-card">
            <MixCard mix={mix} />
          </div>
        </div>
      ))}
    </HomeRail>
  );
}

export function TrackRail({ title, videos, seeAllHref }) {
  if (!videos?.length) return null;
  return (
    <HomeRail title={title} seeAllHref={seeAllHref}>
      {videos.map((video) => (
        <div key={video.id} className="home-rail-card" data-home-track={video.id} data-home-recording={canonicalSongIdentity(video)}>
          <HomeSquareCard video={video} queue={videos} />
        </div>
      ))}
    </HomeRail>
  );
}
