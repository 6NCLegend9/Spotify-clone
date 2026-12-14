"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ContextMenuTarget from "@/components/ContextMenuTarget";
import PlaylistItemMenu from "@/components/PlaylistItemMenu";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  ArrowLeft as FiArrowLeft,
  ChevronDown as FiChevronDown,
  Folder as FiFolder,
  HardDrive as FiHardDrive,
  LayoutGrid as FiGrid,
  Heart as FiHeart,
  List as FiList,
  Lock as FiLock,
  Plus as FiPlus,
  Search as FiSearch,
  Users as FiUsers,
  Zap as FiZap,
  Pin as BsPinAngleFill,
} from "lucide-react";

import PlaylistModal from "@/components/Sidebar/PlaylistModal";
import RecommendationPlaylistCard from "@/components/RecommendationPlaylistCard";
import PlaylistCover from "@/components/PlaylistCover";
import LikePlaylistButton from "@/components/LikePlaylistButton";
import EmptyState from "@/components/EmptyState";
import UserMessage from "@/components/UserMessage";
import { CardGridSkeleton } from "@/components/Skeleton";
import { cleanTitle } from "@/utils/text";
import { getUserPlaylists } from "@/services/playlistApi";
import {
  getFavouriteLibrary,
  getPublicLibrary,
  hydrateYouTubeTracks,
  validYouTubeIds,
} from "@/services/libraryApi";
import { PLAYLIST_CATEGORIES } from "@/utils/playlistThemes";
import { toUserError } from "@/utils/userError";
import { readNavCache, writeNavCache } from "@/utils/navCache";
import useAccountScope from "@/hooks/useAccountScope";
import useLibraryPresentation from "@/hooks/useLibraryPresentation";
import { LIBRARY_SORTS, groupLibraryFolders, libraryFolderNames, sortLibraryItems } from "@/utils/libraryPresentation.mjs";
import { PLAYLISTS_CHANGED_EVENT, applyPlaylistChange, isCurrentPlaylistEvent } from "@/utils/playlistEvents.mjs";

const SORT_OPTIONS = LIBRARY_SORTS;

const LIBRARY_CACHE_KEY = "library";

function relativeDate(value) {
  if (!value) return "Not updated yet";
  const elapsed = Date.now() - new Date(value).getTime();
  const days = Math.max(0, Math.floor(elapsed / 86400000));
  if (days === 0) return "Updated today";
  if (days === 1) return "Updated yesterday";
  if (days < 30) return `Updated ${days} days ago`;
  return `Updated ${new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

function ownerDetails(playlist, currentUserId) {
  const ownerId = playlist.user?._id || playlist.user;
  const ownedByUser = ownerId?.toString() === currentUserId;
  return {
    ownedByUser,
    creator: ownedByUser ? "You" : playlist.user?.userName || "HeyKasa listener",
  };
}

function CollectionBadges({ item }) {
  return (
    <div className="mt-3 flex min-h-6 flex-wrap items-center gap-2 text-[10px] font-semibold uppercase text-gray-300">
      {item.pinned && (
        <span className="inline-flex items-center gap-1"><BsPinAngleFill size="1em" fill="currentColor" className="text-[#3CC8D8]" /> Pinned</span>
      )}
      {item.smartShuffle && (
        <span className="inline-flex items-center gap-1"><FiZap size="1em" className="text-[var(--accent)]" /> Shuffle + Discovery</span>
      )}
      {item.collaborative && (
        <span className="inline-flex items-center gap-1"><FiUsers size="1em" /> Collaborative</span>
      )}
    </div>
  );
}

function CollectionCover({ item }) {
  if (item.type === "folder") {
    return (
      <div className="grid aspect-square w-full place-items-center bg-[var(--navy-raised)]">
        <FiFolder size="1em" aria-hidden="true" className="h-14 w-14 text-[#3CC8D8]" />
      </div>
    );
  }
  if (item.type === "liked") {
    return (
      <div className="grid aspect-square w-full place-items-center bg-gradient-to-br from-[#2FB9CB] via-[#0E7385] to-[#178EA2]">
        <FiHeart size="1em" className="h-16 w-16 fill-white text-white" />
      </div>
    );
  }
  if (item.type === "files") {
    return (
      <div className="grid aspect-square w-full place-items-center bg-gradient-to-br from-[#155874] via-[#1e2b3c] to-[#31b7ad]">
        <FiHardDrive size="1em" className="h-16 w-16 text-white" />
      </div>
    );
  }
  return <PlaylistCover playlist={item} />;
}

function GridItem({ item, folders, onOpenFolder }) {
  if (item.type === "folder") {
    return (
      <button type="button" onClick={() => onOpenFolder(item.folder)} className="library-tile group block min-w-0 text-left">
        <div className="overflow-hidden rounded-[4px] shadow-xl"><CollectionCover item={item} /></div>
        <h2 className="home-shelf-title mt-3">{item.title}</h2>
        <p className="home-shelf-subtitle">{item.meta}</p>
      </button>
    );
  }
  return (
    <ContextMenuTarget className="library-tile group relative min-w-0">
      <Link href={item.href} className="block focus-visible:outline-none">
        <div className="overflow-hidden rounded-[4px] shadow-xl">
          <CollectionCover item={item} />
        </div>
        <h2 className="home-shelf-title mt-3">{cleanTitle(item.title)}</h2>
        <p className="home-shelf-subtitle">{item.meta}</p>
        <p className="mt-1 truncate text-xs text-gray-500">{item.updatedLabel}</p>
        {item.category && item.type === "playlist" ? (
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-[#3CC8D8]">{item.category}{item.subgenre ? ` · ${item.subgenre}` : ""}</p>
        ) : null}
        <CollectionBadges item={item} />
      </Link>
      {item.type === "playlist" ? (
        <div className="pointer-hover-action absolute right-2 top-2">
          <LikePlaylistButton playlist={item} className="bg-black/50 backdrop-blur" />
        </div>
      ) : null}
      {item.type === "playlist" && <PlaylistItemMenu playlist={item} folders={folders} className="absolute bottom-2 right-2 bg-black/60" />}
    </ContextMenuTarget>
  );
}

function ListItem({ item, folders, onOpenFolder }) {
  if (item.type === "folder") {
    return (
      <button type="button" onClick={() => onOpenFolder(item.folder)} className="grid min-h-[76px] w-full grid-cols-[56px_minmax(0,1fr)] items-center gap-3 rounded-md px-2 py-2 text-left transition duration-200 ease-out hover:bg-white/[0.07] sm:grid-cols-[64px_minmax(0,1fr)]">
        <div className="overflow-hidden rounded-[4px]"><CollectionCover item={item} /></div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-white sm:text-base">{item.title}</h2>
          <p className="mt-1 truncate text-xs text-gray-400">{item.meta}</p>
        </div>
      </button>
    );
  }
  return (
    <ContextMenuTarget className="group grid min-h-[76px] grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2 py-2 transition duration-200 ease-out hover:bg-white/[0.07] sm:grid-cols-[64px_minmax(0,1fr)_minmax(150px,0.6fr)_auto]">
      <Link href={item.href} className="contents">
        <div className="overflow-hidden rounded-[4px]"><CollectionCover item={item} /></div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-white sm:text-base">{cleanTitle(item.title)}</h2>
          <p className="mt-1 truncate text-xs text-gray-400">{item.meta}{item.category ? ` · ${item.category}` : ""}</p>
        </div>
        <p className="hidden truncate text-xs text-gray-400 sm:block">{item.updatedLabel}</p>
      </Link>
      {item.type === "playlist" ? <div className="flex"><LikePlaylistButton playlist={item} /><PlaylistItemMenu playlist={item} folders={folders} /></div> : <CollectionBadges item={item} />}
    </ContextMenuTarget>
  );
}

function GuestLibrary({ playlists, loading, error, onRetry }) {
  return (
    <>
      <section className="glass-panel mt-2 flex flex-col gap-5 rounded-2xl px-5 py-7 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div className="flex min-w-0 items-start gap-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10 text-[#3CC8D8]"><FiLock size="1em" /></span>
          <div>
            <h2 className="text-xl font-bold text-white">Keep every favorite within reach</h2>
            <p className="mt-2 max-w-xl text-sm text-gray-300">Save your favorite tracks in one place. Log in or create a free account.</p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link href="/login" className="btn-primary h-10 px-5 text-sm">Log in</Link>
          <Link href="/signup" className="btn-ghost h-10 px-5 text-sm">Sign up</Link>
        </div>
      </section>

      <section className="mt-10" aria-labelledby="featured-public-playlists">
        <div className="mb-5">
          <p className="text-xs font-semibold uppercase text-[#3CC8D8]">Public playlists</p>
          <h2 id="featured-public-playlists" className="mt-2 text-2xl font-bold text-white">Featured for everyone</h2>
        </div>
        {loading && <CardGridSkeleton count={5} />}
        {!loading && error && (
          <UserMessage
            title={error.title}
            message={error.message}
            onRetry={onRetry}
          />
        )}
        {!loading && !error && playlists.length === 0 && (
          <EmptyState
            title="No featured playlists right now"
            message="Check back soon for more music."
          />
        )}
        {!loading && !error && playlists.length > 0 && (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4">
            {playlists.map((playlist) => (
              <RecommendationPlaylistCard key={playlist.id} playlist={playlist} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}

export default function LibraryView() {
  const { data: session } = useSession();
  const scope = useAccountScope();
  return <AccountLibraryView key={scope.key} session={session} scope={scope} />;
}

function AccountLibraryView({ session, scope }) {
  const { status, owner } = scope;
  const cacheKey = `${LIBRARY_CACHE_KEY}:${scope.key}`;
  const cached = owner && scope.isCurrentView() && (status !== "authenticated" || scope.isCurrent()) ? readNavCache(cacheKey) : null;
  const [filter, setFilter] = useState("all");
  const { view, sort, setView, setSort } = useLibraryPresentation(owner);
  const [query, setQuery] = useState("");
  const [openFolder, setOpenFolder] = useState("");
  const [favourites, setFavourites] = useState(() => cached?.favourites ?? null);
  const [playlists, setPlaylists] = useState(() => cached?.playlists ?? []);
  const [publicPlaylists, setPublicPlaylists] = useState(() => cached?.publicPlaylists ?? []);
  const [covers, setCovers] = useState(() => cached?.covers ?? {});
  const [loading, setLoading] = useState(() => !cached);
  const [error, setError] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestGeneration = useRef(0);

  useEffect(() => {
    const onPlaylistsChanged = (event) => {
      if (!isCurrentPlaylistEvent(event, scope)) return;
      requestGeneration.current += 1;
      if (event.detail?.playlist?._id || event.detail?.deletedId) {
        setPlaylists((current) => {
          if (!scope.isCurrent()) return current;
          const next = applyPlaylistChange(current, event.detail, owner);
          if (favourites) writeNavCache(cacheKey, { favourites, playlists: next, publicPlaylists: [], covers });
          return next;
        });
        setError(null);
      }
      setRefreshKey((value) => value + 1);
    };
    window.addEventListener(PLAYLISTS_CHANGED_EVENT, onPlaylistsChanged);
    return () => window.removeEventListener(PLAYLISTS_CHANGED_EVENT, onPlaylistsChanged);
  }, [scope, owner, cacheKey, favourites, covers]);

  useEffect(() => {
    if (!owner || status === "loading" || !scope.isCurrentView()) return;
    if (status === "authenticated" && !scope.isCurrent()) {
      setError(toUserError({ code: "UNAUTHORIZED" }));
      setLoading(false);
      return;
    }
    let active = true;
    const request = ++requestGeneration.current;
    const current = () => active && request === requestGeneration.current
      && (status === "authenticated" ? scope.isCurrent() : scope.isCurrentView());

    const loadLibrary = async () => {
      if (!readNavCache(cacheKey)) setLoading(true);
      setError(null);
      try {
        if (status === "unauthenticated") {
          const publicData = await getPublicLibrary();
          if (current()) {
            const nextPublic = Array.isArray(publicData?.sections?.featuredPlaylists)
              ? publicData.sections.featuredPlaylists.filter(
                (playlist) => playlist && typeof playlist === "object" && playlist.id,
              )
              : [];
            setPublicPlaylists(nextPublic);
            writeNavCache(cacheKey, {
              favourites: null,
              playlists: [],
              publicPlaylists: nextPublic,
              covers: {},
            });
          }
          return;
        }

        const [favouriteData, playlistData] = await Promise.all([
          getFavouriteLibrary(),
          getUserPlaylists(),
        ]);
        if (!current()) return;
        if (!playlistData?.success) throw playlistData;
        const nextPlaylists = Array.isArray(playlistData.data?.playlists)
          ? playlistData.data.playlists.filter(
            (playlist) => playlist && typeof playlist === "object" && playlist._id,
          )
          : [];
        const coverIds = nextPlaylists.map((playlist) => validYouTubeIds(playlist.songs)[0]).filter(Boolean);
        let coverTracks = [];
        try {
          coverTracks = await hydrateYouTubeTracks(coverIds);
        } catch {
          // Covers are optional; keep the loaded collections usable.
        }
        if (current()) {
          const nextCovers = Object.fromEntries(coverTracks.map((track) => [track.id, track.thumbnail]));
          setFavourites(favouriteData);
          setPlaylists(nextPlaylists);
          setCovers(nextCovers);
          writeNavCache(cacheKey, {
            favourites: favouriteData,
            playlists: nextPlaylists,
            publicPlaylists: [],
            covers: nextCovers,
          });
        }
      } catch (loadError) {
        if (current()) {
          const normalized = toUserError(loadError);
          setError(normalized.code === "UNAUTHORIZED"
            ? normalized
            : toUserError(loadError, {
              title: "Library unavailable",
              message: "We couldn’t load your library. Please try again.",
            }));
        }
      } finally {
        if (current()) setLoading(false);
      }
    };

    loadLibrary();
    return () => {
      active = false;
    };
  }, [refreshKey, scope, status, owner, cacheKey]);

  const items = useMemo(() => {
    if (status !== "authenticated" || !favourites) return [];
    const currentUserId = session?.user?.id;
    const favouriteIds = validYouTubeIds(favourites.favourites);
    const likedDates = Object.values(favourites.favouriteAddedAt || {}).filter(Boolean);
    const likedUpdatedAt = likedDates.sort().at(-1) || favourites.updatedAt;
    const likedItem = {
      id: "liked",
      type: "liked",
      href: "/library/liked",
      title: "Liked Songs",
      meta: `${favouriteIds.length.toLocaleString()} ${favouriteIds.length === 1 ? "song" : "songs"}`,
      updatedAt: likedUpdatedAt,
      createdAt: favourites.createdAt,
      updatedLabel: relativeDate(likedUpdatedAt),
      creator: "You",
      pinned: true,
    };
    // Music files the person added from this device; they never leave it.
    const filesItem = {
      id: "files",
      type: "files",
      href: "/library/files",
      title: "Your files",
      meta: "Music on this device",
      updatedLabel: "Stays on this device",
      creator: "You",
      pinned: true,
    };
    const playlistItems = playlists.map((playlist) => {
      const { ownedByUser, creator } = ownerDetails(playlist, currentUserId);
      const songIds = validYouTubeIds(playlist.songs);
      const songCount = Array.isArray(playlist.items) ? playlist.items.length : songIds.length;
      return {
        ...playlist,
        id: playlist._id,
        type: "playlist",
        href: `/library/playlist/${playlist._id}`,
        title: playlist.name,
        creator,
        ownedByUser,
        collaborative: (playlist.collaborators?.length || 0) > 0,
        meta: `${ownedByUser ? "By You" : `By ${creator}`} • ${songCount.toLocaleString()} ${songCount === 1 ? "song" : "songs"}`,
        updatedLabel: relativeDate(playlist.updatedAt),
        cover: playlist.coverImage || covers[songIds[0]],
      };
    });

    const visible = playlistItems.filter((item) => {
      if (filter === "by-you") return item.ownedByUser;
      if (filter === "liked") return Boolean(item.liked);
      if (PLAYLIST_CATEGORIES.includes(filter)) return item.category === filter;
      return true;
    });
    const list = ["all", "playlists", "by-you", "liked"].includes(filter) ? [likedItem, filesItem, ...visible] : visible;
    const matches = list.filter((item) => `${item.title} ${item.creator}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    return sortLibraryItems(query.trim() ? matches : groupLibraryFolders(matches, openFolder), sort);
  }, [covers, favourites, filter, playlists, session?.user?.id, sort, status, query, openFolder]);
  const folderNames = useMemo(() => libraryFolderNames(playlists), [playlists]);
  // Leave a folder once its last playlist has moved out.
  useEffect(() => {
    if (openFolder && !folderNames.includes(openFolder)) setOpenFolder("");
  }, [folderNames, openFolder]);

  return (
    <main className="page page-library text-white">
      <header className="page-hero">
        <div>
          <p className="eyebrow">Your collection</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Your Library</h1>
          <p className="mt-2 text-sm text-[#9aa8b5]">Saved music and playlists, organized your way.</p>
        </div>
        {status === "authenticated" && (
          <button type="button" onClick={() => setShowCreate(true)} className="btn-primary h-10 px-4 text-sm">
            <FiPlus size="1em" /> New playlist
          </button>
        )}
      </header>

      {status === "loading" ? (
        <div className="mt-8"><CardGridSkeleton /></div>
      ) : status !== "authenticated" ? (
        <GuestLibrary
          playlists={publicPlaylists}
          loading={loading}
          error={error}
          onRetry={() => setRefreshKey((value) => value + 1)}
        />
      ) : (
        <>
          <section className="mt-8 flex flex-col gap-4 border-y border-white/10 py-4 lg:flex-row lg:items-center lg:justify-between" aria-label="Library controls">
            <div className="flex flex-wrap gap-2" aria-label="Library filters">
              {[["all", "All"], ["playlists", "Playlists"], ["by-you", "By You"], ["liked", "Liked"]].map(([value, label]) => (
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={`home-chip ${filter === value ? "is-active" : ""}`}>
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-h-11 items-center gap-2 rounded bg-[var(--navy-raised)] px-3 text-[var(--muted)]"><FiSearch size="1em" aria-hidden="true" /><span className="sr-only">Search your library</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your library" className="w-40 min-w-0 bg-transparent text-sm text-white outline-none" /></label>
              <label className="relative flex items-center">
                <span className="sr-only">Filter by playlist type</span>
                <select
                  value={PLAYLIST_CATEGORIES.includes(filter) ? filter : ""}
                  onChange={(event) => setFilter(event.target.value || "playlists")}
                  className="min-h-11 appearance-none rounded-full border border-white/10 bg-[#122749] py-0 pl-3 pr-9 text-xs font-semibold text-white outline-none focus:border-[#0E7385]"
                >
                  <option value="">All types</option>
                  {PLAYLIST_CATEGORIES.map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
                <FiChevronDown size="1em" className="pointer-events-none absolute right-3 text-gray-400" />
              </label>
              <div className="flex rounded-md bg-white/[0.07] p-1" aria-label="Library view">
                <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")} className={`grid h-11 w-11 place-items-center rounded ${view === "grid" ? "bg-white text-black" : "text-gray-300 hover:text-white"}`}><FiGrid size="1em" /></button>
                <button type="button" aria-label="List view" title="List view" aria-pressed={view === "list"} onClick={() => setView("list")} className={`grid h-11 w-11 place-items-center rounded ${view === "list" ? "bg-white text-black" : "text-gray-300 hover:text-white"}`}><FiList size="1em" /></button>
              </div>
              <label className="relative flex items-center">
                <span className="sr-only">Sort library</span>
                <select value={sort} onChange={(event) => setSort(event.target.value)} className="min-h-11 appearance-none rounded-md border border-white/10 bg-[#122749] py-0 pl-3 pr-9 text-xs font-semibold text-white outline-none focus:border-[#0E7385]">
                  {SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <FiChevronDown size="1em" className="pointer-events-none absolute right-3 text-gray-400" />
              </label>
            </div>
          </section>

          {openFolder && !query.trim() && (
            <div className="mt-6 flex items-center gap-3">
              <button type="button" onClick={() => setOpenFolder("")} aria-label="Back to Your Library" title="Back to Your Library" className="icon-btn h-11 w-11"><FiArrowLeft size="1em" /></button>
              <h2 className="flex min-w-0 items-center gap-2 text-xl font-bold"><FiFolder size="1em" aria-hidden="true" className="shrink-0 text-[#3CC8D8]" /><span className="truncate">{openFolder}</span></h2>
            </div>
          )}
          {loading && items.length === 0 && <div className="mt-6"><CardGridSkeleton /></div>}
          {!loading && error && (
            <div className="mt-8">
              <UserMessage
                title={error.title}
                message={error.message}
                onRetry={() => setRefreshKey((value) => value + 1)}
                href={error.action === "login" ? "/login" : undefined}
                hrefLabel="Log in"
              />
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <div className="mt-8">
              <EmptyState
                title={query ? "No results found" : "No playlists here yet"}
                message={query ? `Nothing matches “${query}”. Try another name or artist.` : filter === "all" ? "Create a playlist to start building your library." : "Try another filter or create a new playlist."}
                actionLabel={query ? "Clear search" : filter === "all" ? "Create playlist" : "Show all"}
                onAction={query ? () => setQuery("") : filter === "all" ? () => setShowCreate(true) : () => setFilter("all")}
              />
            </div>
          )}
          {!loading && !error && view === "grid" && (
            <section className="collection-grid mt-6" aria-label="Library collections">
              {items.map((item) => <GridItem key={item.id} item={item} folders={folderNames} onOpenFolder={setOpenFolder} />)}
            </section>
          )}
          {!loading && !error && view === "list" && (
            <section className="mt-6 space-y-1" aria-label="Library collections">
              {items.map((item) => <ListItem key={item.id} item={item} folders={folderNames} onOpenFolder={setOpenFolder} />)}
            </section>
          )}
        </>
      )}
      <PlaylistModal show={showCreate} setShow={setShowCreate} />
    </main>
  );
}
