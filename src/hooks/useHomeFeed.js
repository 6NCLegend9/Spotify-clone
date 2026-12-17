"use client";

import { HISTORY_CHANGED, prependHistory } from "@/utils/recentActivity.mjs";
import { useEffect, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useSession } from "next-auth/react";
import { setProgress } from "@/redux/features/loadingBarSlice";
import { requestJson } from "@/services/http";
import { getUserPlaylists } from "@/services/playlistApi";
import { toUserError } from "@/utils/userError";
import { accountOwner, readAccountCache, writeAccountCache } from "@/utils/accountCache.mjs";
import { isTrackAllowed } from "@/utils/explicitContent.mjs";
import { discoverySeenIds, homeDiscoveryIds, discoveryPlaylistIds, homeDiscoveryPlaylistIds } from "@/utils/homeDiscovery.mjs";

const HOME_CACHE_KEY = "HayKasa-home-recommendations-v3";
const HOME_CACHE_TTL = 5 * 60_000;

const normalizeHistory = (value) =>
  (Array.isArray(value) ? value : []).filter(
    (song) =>
      song &&
      typeof song === "object" &&
      ((typeof song.id === "string" && song.id.trim()) ||
        (typeof song.id === "number" && Number.isFinite(song.id))) &&
      ((typeof song.name === "string" && song.name.trim()) ||
        (typeof song.title === "string" && song.title.trim())),
  );

const readHomeCache = (owner, maxAge = HOME_CACHE_TTL) => {
  try {
    return readAccountCache(sessionStorage, HOME_CACHE_KEY, owner, maxAge);
  } catch {
    return null;
  }
};

const writeHomeCache = (owner, value) => {
  try {
    writeAccountCache(sessionStorage, HOME_CACHE_KEY, owner, value);
  } catch {
    // Storage may be unavailable.
  }
};

export default function useHomeFeed() {
  const dispatch = useDispatch();
  const { data: session, status } = useSession();
  const privateSession = useSelector((state) => state.settings.privateSession);
  const allowExplicit = useSelector((state) => state.settings.explicitContent === true);
  const owner = accountOwner(session, status);
  const [home, setHome] = useState({ owner: null, data: null });
  const data = owner && home.owner === owner && home.privateSession === privateSession ? home.data : null;
  const [libraryOwner, setLibraryOwner] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [retryKey, setRetryKey] = useState(0);
  const [history, setHistory] = useState([]);
  const [playlists, setPlaylists] = useState([]);
  const [releases, setReleases] = useState([]);
  const recentIdsQuery = !privateSession && libraryOwner === owner
    ? discoverySeenIds(history.map((track) => track.id)).join(",") : "";

  useEffect(() => {
    setHome({ owner, privateSession, data: null });
    setError(null);
    setLoading(true);
    if (!owner) return;
    const controller = new AbortController();
    let cancelled = false;
    const cached = privateSession ? null : readHomeCache(owner);
    const previous = privateSession ? null : readHomeCache(owner, 24 * 60 * 60_000);
    const seenIds = discoverySeenIds([...(previous?.seenIds || []), ...homeDiscoveryIds(previous?.sections)]);
    const seenPlaylistIds = discoveryPlaylistIds([...(previous?.seenPlaylistIds || []), ...homeDiscoveryPlaylistIds(previous?.sections)]);
    if (cached) {
      setHome({ owner, privateSession, data: cached });
      setLoading(false);
    }
    const fetchData = async () => {
      setRefreshing(true);
      setError(null);
      if (!cached) {
        setLoading(true);
        dispatch(setProgress(70));
      }
      try {
        const query = new URLSearchParams();
        if (recentIdsQuery) query.set("recent", recentIdsQuery);
        if (seenIds.length) query.set("seen", seenIds.join(","));
        if (seenPlaylistIds.length) query.set("seenPlaylists", seenPlaylistIds.join(","));
        const res = await requestJson(`/api/recommendations${query.toString() ? `?${query}` : ""}`, {
          signal: controller.signal,
          cache: "no-store",
          fallbackTitle: "Home is temporarily unavailable",
          fallbackMessage: "We couldn’t load your recommendations. Please try again.",
        });
        if (cancelled) return;
        if (res?.sections) {
          setHome({ owner, privateSession, data: res });
          if (!privateSession) writeHomeCache(owner, {
            ...res,
            seenIds: discoverySeenIds([...seenIds, ...homeDiscoveryIds(res.sections)]),
            seenPlaylistIds: discoveryPlaylistIds([...seenPlaylistIds, ...homeDiscoveryPlaylistIds(res.sections)]),
          });
        } else {
          throw toUserError(
            { code: "INTERNAL_ERROR" },
            {
              title: "Home is temporarily unavailable",
              message: "We couldn’t load your recommendations. Please try again.",
            },
          );
        }
      } catch (caught) {
        if (!cancelled && !controller.signal.aborted) {
          setError(
            toUserError(caught, {
              title: "Home is temporarily unavailable",
              message: "We couldn’t load your recommendations. Please try again.",
            }),
          );
          if (!cached) setHome({ owner, privateSession, data: null });
        }
      } finally {
        if (!cancelled) {
          dispatch(setProgress(100));
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void fetchData();
    const onPreferencesChanged = () => {
      try { sessionStorage.removeItem(`${HOME_CACHE_KEY}:${encodeURIComponent(owner)}`); } catch {}
      setRetryKey((value) => value + 1);
    };
    window.addEventListener("favourites-changed", onPreferencesChanged);
    window.addEventListener("heykasa:preferences-changed", onPreferencesChanged);
    return () => {
      cancelled = true;
      controller.abort();
      window.removeEventListener("favourites-changed", onPreferencesChanged);
      window.removeEventListener("heykasa:preferences-changed", onPreferencesChanged);
    };
  }, [dispatch, retryKey, owner, privateSession, recentIdsQuery]);

  useEffect(() => {
    setLibraryOwner(owner);
    setHistory([]);
    setPlaylists([]);
    setReleases([]);
    try {
      localStorage.removeItem("songHistory");
      sessionStorage.removeItem("HayKasa-home-recommendations-v2:authenticated");
    } catch {}
    if (!owner || owner === "guest") return undefined;
    try {
      setHistory(normalizeHistory(readAccountCache(localStorage, "heykasa:history:v1", owner, 30 * 86400_000)));
    } catch {}

    const controller = new AbortController();
    let cancelled = false;

    const pendingHistoryChanges = [];
    const loadHistory = async () => {
      try {
        const json = await requestJson("/api/history", {
          signal: controller.signal,
          fallbackTitle: "Listen Again couldn’t sync",
          fallbackMessage: "Your saved listening history is still available on this device.",
        });
        let syncedHistory = normalizeHistory(json?.data);
        for (const change of pendingHistoryChanges) {
          if (change.entry) syncedHistory = prependHistory(syncedHistory, change.entry);
          if (change.removedId) syncedHistory = syncedHistory.filter((track) => track.id !== change.removedId);
        }
        if (!cancelled && json?.success) {
          setHistory(syncedHistory);
          if (!privateSession) {
            try { writeAccountCache(localStorage, "heykasa:history:v1", owner, syncedHistory); } catch {}
          }
        }
      } catch {
        // Local history still fills Jump back in.
      }
    };

    let playlistRequest = 0;
    const loadPlaylists = async () => {
      const request = ++playlistRequest;
      try {
        const res = await getUserPlaylists();
        if (!cancelled && request === playlistRequest && res?.success === true) {
          setPlaylists(
            Array.isArray(res.data?.playlists)
              ? res.data.playlists.filter(
                  (playlist) => playlist && typeof playlist === "object" && playlist._id,
                )
              : [],
          );
        }
      } catch {
        // Keep the last-known list on transient refresh failures.
      }
    };

    const loadReleases = async () => {
      try {
        const json = await requestJson("/api/followedArtists/releases", {
          signal: controller.signal,
          fallbackTitle: "New releases unavailable",
          fallbackMessage: "We couldn’t load new songs from artists you follow.",
        });
        if (cancelled) return;
        const list = Array.isArray(json?.releases) ? json.releases : [];
        setReleases(list);
      } catch {
        if (!cancelled) setReleases([]);
      }
    };

    void loadHistory();
    void loadPlaylists();
    void loadReleases();

    const onPlaylistsChanged = (event) => {
      if (event.detail?.owner && event.detail.owner !== owner) return;
      const created = event.detail?.playlist;
      if (created?._id) setPlaylists((current) => [created, ...current.filter((item) => item._id !== created._id)]);
      void loadPlaylists();
    };
    const onHistoryChanged = (event) => {
      if (event.detail?.owner !== owner) return;
      pendingHistoryChanges.push(event.detail);
      // A song played from Home is not applied to the page: that re-fetched and reshuffled every
      // shelf mid-visit. Like Spotify's home, it shows up the next time Home opens.
      if (event.detail.removedId) setHistory((current) => current.filter((track) => track.id !== event.detail.removedId));
    };
    window.addEventListener(HISTORY_CHANGED, onHistoryChanged);
    window.addEventListener("heykasa:playlists-changed", onPlaylistsChanged);

    return () => {
      cancelled = true;
      controller.abort();
      window.removeEventListener("heykasa:playlists-changed", onPlaylistsChanged);
      window.removeEventListener(HISTORY_CHANGED, onHistoryChanged);
    };
  }, [retryKey, owner, privateSession]);

  const isPersonalized = data?.mode === "personalized";

  const feed = useMemo(() => {
    const sections = data?.sections || {};
    const recentIds = new Set(libraryOwner === owner ? history.map((track) => track.id) : []);
    const allowed = (tracks) => (Array.isArray(tracks) ? tracks : []).filter((track) => !recentIds.has(track.id) && isTrackAllowed(track, allowExplicit));
    return {
      basis: data?.basis || "popular",
      forYou: sections.forYou ? { ...sections.forYou, tracks: allowed(sections.forYou.tracks) } : { tracks: allowed(sections.trending), playlists: sections.featuredPlaylists || [] },
      explore: sections.explore ? { ...sections.explore, tracks: allowed(sections.explore.tracks) } : { tracks: allowed([...(sections.charts || []), ...(sections.newReleases || [])]), playlists: [] },
      trending: allowed(sections.trending),
      charts: allowed(sections.charts),
      newReleases: allowed(sections.newReleases),
      featuredPlaylists: sections.featuredPlaylists || [],
      genreSections: (Array.isArray(sections.genres) ? sections.genres : []).map((section) => ({ ...section, videos: allowed(section.videos) })),
    };
  }, [data, allowExplicit, history, libraryOwner, owner]);

  const visibleHistory = libraryOwner === owner ? history.filter((track) => isTrackAllowed(track, allowExplicit)) : [];
  const visibleReleases = libraryOwner === owner ? releases.filter((track) => isTrackAllowed(track, allowExplicit)) : [];

  return {
    status,
    loading: !owner || home.owner !== owner || loading,
    refreshing,
    error: home.owner === owner ? error : null,
    retry: () => setRetryKey((value) => value + 1),
    isPersonalized,
    history: visibleHistory,
    playlists: libraryOwner === owner ? playlists : [],
    releases: visibleReleases,
    ...feed,
    hasAny:
      (feed.forYou.tracks?.length || 0) + (feed.forYou.playlists?.length || 0) +
      (feed.explore.tracks?.length || 0) + (feed.explore.playlists?.length || 0) +
      (feed.trending?.length || 0) +
        (feed.charts?.length || 0) +
        (feed.newReleases?.length || 0) +
        (feed.featuredPlaylists?.length || 0) +
        (feed.genreSections || []).reduce((sum, section) => sum + (section.videos?.length || 0), 0) +
        visibleHistory.length + visibleReleases.length + (libraryOwner === owner ? playlists.length : 0) >
      0,
  };
}

