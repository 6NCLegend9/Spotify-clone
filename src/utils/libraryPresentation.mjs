export const LIBRARY_SORTS = [["recents", "Recents"], ["added", "Recently added"], ["alphabetical", "Alphabetical"], ["creator", "Creator"]];

export function sortLibraryItems(items, sort = "recents") {
  const text = (item) => String(item.title || item.name || "");
  const creator = (item) => String(item.creator || item.user?.userName || "");
  const timestamp = (value) => { const date = Date.parse(value); return Number.isFinite(date) ? date : 0; };
  return [...items].sort((left, right) => {
    if (Boolean(left.pinned) !== Boolean(right.pinned)) return left.pinned ? -1 : 1;
    if (sort === "alphabetical") return text(left).localeCompare(text(right));
    if (sort === "creator") return creator(left).localeCompare(creator(right)) || text(left).localeCompare(text(right));
    const field = sort === "added" ? "createdAt" : "updatedAt";
    return timestamp(right[field]) - timestamp(left[field]) || text(left).localeCompare(text(right));
  });
}

// Collapse the owner's playlists into one item per folder, or, inside a folder,
// keep only that folder's playlists. Searching shows matches flat, folders and all.
export function groupLibraryFolders(items, openFolder = "") {
  if (openFolder) return items.filter((item) => item.type === "playlist" && item.folder === openFolder);
  const folders = new Map();
  const rest = [];
  for (const item of items) {
    if (item.type !== "playlist" || !item.folder) { rest.push(item); continue; }
    const group = folders.get(item.folder) || { playlists: [] };
    group.playlists.push(item);
    folders.set(item.folder, group);
  }
  const latest = (list, field, pick) => list.map((item) => item[field]).filter(Boolean).sort().at(pick);
  return [...rest, ...[...folders].map(([name, { playlists }]) => ({
    id: `folder:${name}`,
    type: "folder",
    folder: name,
    title: name,
    creator: "You",
    meta: `Folder • ${playlists.length} ${playlists.length === 1 ? "playlist" : "playlists"}`,
    updatedAt: latest(playlists, "updatedAt", -1),
    createdAt: latest(playlists, "createdAt", 0),
    pinned: playlists.some((item) => item.pinned),
  }))];
}

export function libraryFolderNames(items) {
  return [...new Set(items.filter((item) => item.folder).map((item) => item.folder))]
    .sort((left, right) => left.localeCompare(right));
}
