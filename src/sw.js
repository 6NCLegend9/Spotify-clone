/* global self */
import {
  CacheFirst,
  CacheableResponsePlugin,
  ExpirationPlugin,
  NetworkFirst,
  NetworkOnly,
  Serwist,
  StaleWhileRevalidate,
} from "serwist";
import {
  LIBRARY_API_CACHE,
  SONG_DETAILS_CACHE,
  LIBRARY_PAGE_CACHE,
  LIBRARY_PAGES,
  OFFLINE_MESSAGE,
  ONLINE_MESSAGE,
  THUMBNAIL_CACHE,
  THUMBNAIL_MAX_ENTRIES,
  offlineStrategy,
} from "./utils/offlineLibrary.mjs";

const PRIVATE_ROUTE = /^\/(?:login|signup|resend-verification|reset-password|verify-email)(?:\/|$)/;

const strategyOf = ({ request, url, sameOrigin }) => offlineStrategy({
  url, method: request.method, mode: request.mode, destination: request.destination, sameOrigin,
});

// Tells the page its data came from the cache, so it can show the offline banner even when navigator.onLine lies.
const offlineNotice = {
  fetchDidFail: async ({ event }) => {
    const client = event?.clientId ? await self.clients.get(event.clientId) : null;
    client?.postMessage({ type: OFFLINE_MESSAGE });
  },
  // A later success lifts the banner, so one dropped request never pins the app in offline mode.
  fetchDidSucceed: async ({ event, response }) => {
    const client = event?.clientId ? await self.clients.get(event.clientId) : null;
    client?.postMessage({ type: ONLINE_MESSAGE });
    return response;
  },
};

const libraryFirst = (cacheName, maxEntries, matchOptions) => new NetworkFirst({
  cacheName,
  networkTimeoutSeconds: 10,
  matchOptions,
  plugins: [
    offlineNotice,
    new CacheableResponsePlugin({ statuses: [200] }),
    new ExpirationPlugin({ maxEntries, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true }),
  ],
});

// Warm the library shells so the library opens offline before the user has visited every page.
self.addEventListener("activate", () => {
  // Not in waitUntil: an activating worker holds every fetch until waitUntil settles.
  void (async () => {
    const cache = await caches.open(LIBRARY_PAGE_CACHE);
    await Promise.all(LIBRARY_PAGES.map(async (path) => {
      try {
        const response = await fetch(path, { credentials: "include", signal: AbortSignal.timeout(5000) });
        if (response.ok) await cache.put(path, response);
      } catch {
        // Offline at install time: the page is cached on its first online visit instead.
      }
    }));
  })();
});

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  precacheOptions: {
    cleanupOutdatedCaches: true,
  },
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: false,
  disableDevLogs: true,
  runtimeCaching: [
    // Library data and page shells: network first, cache when offline. Auth, catalog and other
    // YouTube routes never reach these rules (see offlineStrategy).
    {
      matcher: (context) => strategyOf(context) === "library-api",
      handler: libraryFirst(LIBRARY_API_CACHE, 64),
    },
    {
      matcher: (context) => strategyOf(context) === "library-songs",
      handler: libraryFirst(SONG_DETAILS_CACHE, 256),
    },
    {
      matcher: (context) => strategyOf(context) === "library-page",
      handler: libraryFirst(LIBRARY_PAGE_CACHE, 32, { ignoreSearch: true }),
    },
    {
      // Thumbnails the user has seen, so offline rows keep their art. Opaque responses are
      // fine here: a broken thumbnail falls back to the row's placeholder.
      matcher: (context) => strategyOf(context) === "thumbnail",
      handler: new CacheFirst({
        cacheName: THUMBNAIL_CACHE,
        plugins: [
          new CacheableResponsePlugin({ statuses: [0, 200] }),
          new ExpirationPlugin({ maxEntries: THUMBNAIL_MAX_ENTRIES, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true }),
        ],
      }),
    },
    {
      matcher: ({ sameOrigin, url }) => (
        sameOrigin
        && (
          url.pathname === "/api"
          || url.pathname.startsWith("/api/")
          || PRIVATE_ROUTE.test(url.pathname)
        )
      ),
      handler: new NetworkOnly(),
    },
    {
      matcher: ({ sameOrigin, request }) => (
        sameOrigin
        && ["script", "style", "worker", "font"].includes(request.destination)
      ),
      handler: new CacheFirst({
        cacheName: "static-resources",
        plugins: [
          new ExpirationPlugin({
            maxEntries: 96,
            maxAgeSeconds: 30 * 24 * 60 * 60,
          }),
        ],
      }),
    },
    {
      // Keep cross-origin images out of the service worker. YouTube thumbnails
      // and avatar CDNs can return opaque responses; caching them here caused
      // stale/broken media in the previous worker.
      matcher: ({ sameOrigin, request }) => sameOrigin && request.destination === "image",
      handler: new StaleWhileRevalidate({
        cacheName: "image-resources",
        plugins: [
          new ExpirationPlugin({
            maxEntries: 128,
            maxAgeSeconds: 7 * 24 * 60 * 60,
          }),
          new CacheableResponsePlugin({
            statuses: [0, 200],
          }),
        ],
      }),
    },
  ],
});

serwist.addEventListeners();
