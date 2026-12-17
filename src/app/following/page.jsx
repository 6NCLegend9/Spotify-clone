"use client";

import AccessNotice from "@/components/StatusScreen/AccessNotice";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import MediaImage from "@/components/MediaImage";
import EmptyState from "@/components/EmptyState";
import UserMessage from "@/components/UserMessage";
import { requestJson } from "@/services/http";
import { buildYoutubeSearchUrl } from "@/utils/youtubeSearchUrl.mjs";
import { toUserError } from "@/utils/userError";
import { readNavCache, writeNavCache } from "@/utils/navCache";
import { followedArtistsForDisplay } from "@/utils/followedArtistsList.mjs";
import { accountOwner } from "@/utils/accountCache.mjs";
import { preferredArtistChannel } from "@/utils/artistNavigation.mjs";

const FOLLOWING_CACHE_KEY = "following";
// Follows already tried in this tab, so a failed repair isn't searched and PATCHed again on every visit.
// shortcut: forgotten on reload, so a follow with no match is retried once per page load; persist it if that shows up in logs.
const repairAttempted = new Set();

export default function FollowingPage() {
  const { data: session, status } = useSession();
  const owner = accountOwner(session, status);
  return <AccountFollowing key={owner || status} status={status} owner={owner} />;
}

function AccountFollowing({ status, owner }) {
  const cacheKey = `${FOLLOWING_CACHE_KEY}:${owner}`;
  const cached = owner ? readNavCache(cacheKey) : null;
  const [artists, setArtists] = useState(() => cached ?? []);
  const [loading, setLoading] = useState(() => !cached);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!owner) {
      setLoading(true);
      return undefined;
    }
    if (status !== "authenticated") {
      setArtists([]);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    const load = async () => {
      if (!readNavCache(cacheKey)) setLoading(true);
      setError(null);
      try {
        const json = await requestJson("/api/followedArtists", {
          signal: controller.signal,
          fallbackTitle: "Following unavailable",
          fallbackMessage: "We couldn’t load the artists you follow.",
        });
        if (!active) return;
        const merged = followedArtistsForDisplay({ followedArtists: json?.data, followedArtistsMeta: json?.artists });
        setArtists(merged);
        writeNavCache(cacheKey, merged);
      } catch (loadError) {
        if (active && !controller.signal.aborted) {
          if (!readNavCache(cacheKey)) {
            setError(
              toUserError(loadError, {
                title: "Following unavailable",
                message: "We couldn’t load the artists you follow.",
              }),
            );
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [status, owner, cacheKey]);

  // Repair legacy follows saved with only a name: find the artist with exactly that name so
  // the card links to the artist page, then persist the fix.
  useEffect(() => {
    if (status !== "authenticated" || !owner) return undefined;
    const attemptKey = (artist) => `${owner}:${artist.name.toLowerCase()}`;
    const pending = artists
      .filter((artist) => artist.name && !artist.channelId && !repairAttempted.has(attemptKey(artist)))
      .slice(0, 12);
    if (pending.length === 0) return undefined;
    pending.forEach((artist) => repairAttempted.add(attemptKey(artist)));
    let cancelled = false;
    const resolveMissing = async () => {
      const results = await Promise.all(
        pending.map(async (artist) => {
          try {
            const search = await requestJson(
              buildYoutubeSearchUrl({ type: "channel", q: artist.name }, "discovery"),
              { fallbackTitle: "", fallbackMessage: "" },
            );
            if (cancelled) {
              repairAttempted.delete(attemptKey(artist)); // left the page mid-search: try again next visit
              return null;
            }
            const match = preferredArtistChannel(search?.results, artist.name);
            if (!match) return null;
            const { id: channelId, thumbnail } = match;
            void requestJson("/api/followedArtists", {
              method: "PATCH",
              body: { name: artist.name, channelId, thumbnail },
            }).catch(() => {});
            return { key: artist.name.toLowerCase(), channelId, thumbnail };
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      const updates = new Map(results.filter(Boolean).map((entry) => [entry.key, entry]));
      if (updates.size === 0) return;
      setArtists((current) =>
        current.map((item) => {
          const update = updates.get(item.name.toLowerCase());
          return update
            ? {
                ...item,
                channelId: item.channelId || update.channelId,
                thumbnail: item.thumbnail || update.thumbnail,
              }
            : item;
        }),
      );
    };
    void resolveMissing();
    return () => {
      cancelled = true;
    };
  }, [artists, status, owner]);

  const hrefFor = (artist) =>
    artist.channelId
      ? `/artist/${encodeURIComponent(artist.channelId)}?name=${encodeURIComponent(artist.name)}`
      : `/search/${encodeURIComponent(artist.name)}`;

  return (
    <div className="page text-gray-200">
      <header className="page-hero">
        <div>
          <p className="eyebrow">Your artists</p>
          <h1 className="mt-2 text-3xl font-bold text-white sm:text-4xl">Following</h1>
          <p className="mt-2 text-sm text-[#9aa8b5]">Artists you follow. Open one to see their songs.</p>
        </div>
      </header>

        {status === "unauthenticated" ? (
        <AccessNotice
          as="section"
          title="Log in to see who you follow"
          message="You’re not logged in. The artists you follow are saved to your account, so log in to see them and their new songs, or sign up for free."
        />
      ) : loading && artists.length === 0 ? (
        <p className="mt-8 text-sm text-[#9aa8b5]">Loading artists…</p>
      ) : error ? (
        <div className="mt-8">
          <UserMessage title={error.title} message={error.message} />
        </div>
      ) : artists.length === 0 ? (
        <EmptyState
          eyebrow="Following"
          title="You’re not following anyone yet"
          message="Follow an artist from search or their page to see them here."
          href="/"
          actionLabel="Back to Home"
        />
      ) : (
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
          {artists.map((artist) => (
            <Link
              key={`${artist.name}-${artist.channelId}`}
              href={hrefFor(artist)}
              className="home-shelf-card group text-center"
            >
              <MediaImage
                src={artist.thumbnail}
                size="mq"
                alt=""
                className="mx-auto aspect-square w-full rounded-full object-cover transition duration-200 ease-out group-hover:scale-[1.03]"
              />
              <p className="mt-2 truncate text-sm font-semibold text-white">{artist.name}</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
