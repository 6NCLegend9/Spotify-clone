import Link from "next/link";
import { Moon, Music2, Play, Star } from "lucide-react";
import RecentSearches from "./RecentSearches";

// Each query names a catalog list (scripts/catalog/catalogBuild.mjs buildLists: "Top songs", MusicBrainz genres,
// decades, "New releases") and is still a good YouTube playlist search. scripts/check-catalog.mjs checks both match.
const CATEGORIES = [
  { id: "music", title: "Music", query: "top songs", colors: ["#155961", "#75eddf"], icon: Music2 },
  { id: "hip-hop", title: "Hip-Hop", query: "hip hop", colors: ["#793632", "#ff9c71"], mark: "HH" },
  { id: "rnb", title: "R&B", query: "r&b", colors: ["#59366d", "#d9acff"], mark: "R&B" },
  { id: "pop", title: "Pop", query: "pop", colors: ["#8e365c", "#ff9ccb"], mark: "POP" },
  { id: "afrobeats", title: "Afrobeats", query: "afrobeats", colors: ["#83501e", "#ffce68"], mark: "AFRO" },
  { id: "amapiano", title: "Amapiano", query: "amapiano", colors: ["#284880", "#91bbff"], mark: "AMA" },
  { id: "latin", title: "Latin", query: "latin", colors: ["#95382c", "#ff9664"], mark: "LAT" },
  { id: "dance", title: "Dance / Electronic", query: "electronic", colors: ["#106263", "#76e4f4"], mark: "EDM" },
  { id: "rock", title: "Rock", query: "rock", colors: ["#802f40", "#ef7782"], mark: "ROCK" },
  { id: "kpop", title: "K-Pop", query: "k-pop", colors: ["#4e3789", "#c399ff"], mark: "K" },
  { id: "jazz", title: "Jazz", query: "jazz", colors: ["#704321", "#ffbf77"], mark: "JAZZ" },
  { id: "country", title: "Country", query: "country", colors: ["#3b544b", "#abd4a6"], mark: "C" },
  { id: "chill", title: "Chill", query: "chillout", colors: ["#334d80", "#8ccde9"], mark: "CHILL" },
  { id: "party", title: "Party", query: "dance", colors: ["#973e58", "#ffa398"], icon: Star },
  { id: "sleep", title: "Sleep", query: "ambient", colors: ["#40376e", "#b2a1eb"], icon: Moon },
  { id: "throwbacks", title: "Throwbacks", query: "1990s", colors: ["#1a6261", "#6dd6d7"], mark: "90s" },
];

const QUICK_PICKS = [
  { id: "hits", title: "Today’s Hits", subtitle: "Big tracks right now", query: "top songs", colors: ["#13605e", "#8cece3"] },
  { id: "rap", title: "Rap Right Now", subtitle: "Fresh rap and hip-hop", query: "hip hop", colors: ["#903b37", "#ffa898"] },
  { id: "viral", title: "Viral", subtitle: "Songs moving fast", query: "new releases", colors: ["#523a8c", "#c39cfb"] },
  { id: "late", title: "Late Night R&B", subtitle: "Slow, smooth, after dark", query: "r&b", colors: ["#6b3756", "#ee84c8"] },
];

function playlistHref(query) {
  return `/search/${encodeURIComponent(query)}?type=playlist`;
}

export default function BrowseAll() {
  return (
    <main className="page page-search mx-auto w-full max-w-[1500px] text-gray-200">
      <h1 className="search-title">Search</h1>
      <RecentSearches />
      <section aria-labelledby="browse-all-title">
        <h2 id="browse-all-title" className="mb-4 text-xl font-bold text-white sm:text-2xl">Browse all</h2>
        <div className="browse-grid">
          {CATEGORIES.map((category) => {
            const Icon = category.icon;
            return (
              <Link key={category.id} href={playlistHref(category.query)}
                className="browse-category group relative overflow-hidden rounded-xl p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text)]"
                style={{ "--sleeve": category.colors[0], "--label": category.colors[1] }}
                aria-label={`Browse ${category.title} playlists`}>
                <h3 className="relative z-10 max-w-[85%] text-base font-bold leading-snug text-white">{category.title}</h3>
                <span aria-hidden="true"
                  className="browse-vinyl">
                  {Icon ? <Icon size={28} /> : category.mark}
                </span>
              </Link>
            );
          })}
        </div>
      </section>
      <section className="mt-8 pb-8" aria-labelledby="quick-picks-title">
        <h2 id="quick-picks-title" className="mb-4 text-xl font-bold text-white sm:text-2xl">Popular playlists</h2>
        <div className="browse-picks">
          {QUICK_PICKS.map((pick) => (
            <Link key={pick.id} href={playlistHref(pick.query)}
              className="group flex min-h-[88px] items-center justify-between overflow-hidden rounded-lg border border-white/10 p-4 transition hover:border-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{ "--sleeve": pick.colors[0], "--label": pick.colors[1] }}>
              <span className="min-w-0"><span className="block truncate text-base font-bold text-white">{pick.title}</span><span className="mt-1 block truncate text-xs text-white/70">{pick.subtitle}</span></span>
              <span aria-hidden="true" className="ml-3 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/25 text-sm text-white transition group-hover:bg-white group-hover:text-black"><Play size={16} fill="currentColor" /></span>
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
}
