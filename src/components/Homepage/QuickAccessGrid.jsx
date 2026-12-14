"use client";

import ContextMenuTarget from "@/components/ContextMenuTarget";
import PlaylistItemMenu from "@/components/PlaylistItemMenu";
import Link from "next/link";
import { useDispatch, useSelector } from "react-redux";
import { Play as BsPlayFill, Heart as FiHeart, History } from "lucide-react";

import MediaImage from "@/components/MediaImage";
import PlaylistCover from "@/components/PlaylistCover";
import FxEq from "@/components/FxEq";
import AddToQueueButton from "@/components/AddToQueueButton";
import { playHomeTracks } from "@/utils/playHome";
import { cleanTitle } from "@/utils/text";
import { canonicalSongIdentity } from "@/utils/songIdentity.mjs";

function QuickCard({ children, className = "", playing, ...props }) {
  const Tag = props.href ? Link : "button";
  return (
    <Tag
      type={props.href ? undefined : "button"}
      className={`home-quick-card group ${playing ? "is-playing" : ""} ${className}`}
      {...props}
    >
      {children}
      {playing ? <span className="home-quick-indicator"><FxEq /></span> : (
        <span className="home-quick-play">
          <BsPlayFill size="1em" fill="currentColor" aria-hidden="true" className="text-lg" />
        </span>
      )}
    </Tag>
  );
}

export default function QuickAccessGrid({ items }) {
  const dispatch = useDispatch();
  const { youtubeVideo, activeSong } = useSelector((state) => state.player);

  if (!items?.length) return null;
  // The phones pair Liked Songs with Recently played at the top of the grid.
  const cards = items[0]?.type === "liked" ? [items[0], { type: "recent" }, ...items.slice(1)] : items;

  return (
    <div className="home-quick">
      {cards.slice(0, 8).map((item) => {
        if (item.type === "liked") {
          return (
            <QuickCard key="liked" href="/library/liked" aria-label="Open Liked Songs">
              <span className="home-quick-liked grid h-16 w-16 shrink-0 place-items-center">
                <FiHeart size={17} aria-hidden="true" fill="currentColor" />
              </span>
              <span className="home-quick-title line-clamp-2">Liked Songs</span>
            </QuickCard>
          );
        }

        if (item.type === "recent") {
          return (
            <QuickCard key="recent" href="/recently-played" aria-label="Open Recently played">
              <span className="home-quick-recent grid h-16 w-16 shrink-0 place-items-center">
                <History size={17} aria-hidden="true" />
              </span>
              <span className="home-quick-title line-clamp-2">Recently played</span>
            </QuickCard>
          );
        }

        if (item.type === "playlist") {
          return (
            <ContextMenuTarget key={`playlist-${item.playlist._id}`} className="home-quick-item">
            <QuickCard href={`/library/playlist/${item.playlist._id}`} aria-label={`Open playlist ${item.playlist.name}`} data-home-playlist={`library:${item.playlist._id}`}>
              <span className="h-16 w-16 shrink-0 overflow-hidden">
                <PlaylistCover playlist={item.playlist} className="h-full w-full" />
              </span>
              <span className="home-quick-title line-clamp-2" title={item.playlist.name}>{item.playlist.name}</span>
            </QuickCard>
            <PlaylistItemMenu playlist={item.playlist} className="home-quick-menu" />
            </ContextMenuTarget>
          );
        }

        const title = cleanTitle(item.title || item.name, "Track");
        const playing = youtubeVideo?.id === item.id || activeSong?.id === item.id;
        return (
          <ContextMenuTarget key={`${item.source || "track"}-${item.id}`} className="home-quick-item group relative min-w-0">
            <QuickCard
              playing={playing}
              aria-label={`Play ${title}`}
              data-home-track={item.id}
              data-home-recording={canonicalSongIdentity(item)}
              className="w-full"
              onClick={() => playHomeTracks(dispatch, item.queue || [item], item.queueIndex || 0)}
            >
              {item.thumbnail || item.image ? (
                <MediaImage
                  src={item.thumbnail || item.image?.[2]?.url || item.image?.[1]?.url || item.image?.[0]?.url || ""}
                  size="mq"
                  alt=""
                  className="home-quick-art"
                />
              ) : (
                <span className="home-quick-track-fallback grid h-16 w-16 shrink-0 place-items-center">
                  <BsPlayFill size="1em" fill="currentColor" aria-hidden="true" className="text-xl" />
                </span>
              )}
              <span className="home-quick-title min-w-0 line-clamp-2" title={title}>{title}</span>
            </QuickCard>
            <AddToQueueButton track={item} className="home-quick-menu" />
          </ContextMenuTarget>
        );
      })}
    </div>
  );
}

