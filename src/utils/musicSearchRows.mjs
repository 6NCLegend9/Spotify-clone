// YouTube Music rows (song search results, playlist items) as Data API search items.
const iso = (seconds) => `PT${Math.max(0, Math.floor(Number(seconds) || 0))}S`;

export function musicRowsToSearchItems(rows, maxResults = 32) {
  return (Array.isArray(rows) ? rows : []).filter((row) => /^[A-Za-z0-9_-]{11}$/.test(row?.id || "")).slice(0, maxResults).map((row) => ({
    id: { videoId: row.id },
    snippet: {
      title: String(row.title || row.name || ""),
      channelTitle: (row.artists?.length ? row.artists : row.authors || []).map((artist) => artist?.name).filter(Boolean).join(", ") || row.author?.name || "",
      channelId: (row.artists?.[0] || row.authors?.[0])?.channel_id || "",
      description: "",
      publishedAt: "",
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${row.id}/hqdefault.jpg` } },
    },
    contentDetails: { duration: iso(row.duration?.seconds) },
  })).filter((item) => item.snippet.title);
}
