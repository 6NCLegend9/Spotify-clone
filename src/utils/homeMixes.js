import { MOOD_OPTIONS } from "@/utils/moods";
import { PLAYLIST_CATEGORIES, PLAYLIST_THEMES } from "@/utils/playlistThemes";

export const MIX_PALETTES = [
  { from: "#0C1C38", via: "#3CC8D8", to: "#2FB9CB", bar: "#0e8c7f" },
  { from: "#040A18", via: "#19325A", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#122749", via: "#3CC8D8", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#19325A", via: "#3CC8D8", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#071328", via: "#122749", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#0C1C38", via: "#19325A", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#122749", via: "#3CC8D8", to: "#2FB9CB", bar: "#178EA2" },
  { from: "#040A18", via: "#0C1C38", to: "#2FB9CB", bar: "#178EA2" },
];

function paletteFromGradient(gradient, bar) {
  const hexes = String(gradient || "").match(/#(?:[0-9a-f]{3,8})/gi) || [];
  return {
    from: hexes[0] || "#122749",
    via: hexes[1] || hexes[0] || "#3CC8D8",
    to: hexes[2] || "#0E7385",
    bar: bar || "#0E7385",
  };
}

export function mixBackground(palette = {}) {
  const from = palette.from || "#122749";
  const via = palette.via || from;
  const to = palette.to || "#0E7385";
  return `linear-gradient(rgb(3 8 20 / 40%), rgb(3 8 20 / 40%)), linear-gradient(145deg, ${from} 0%, ${via} 52%, ${to} 100%)`;
}

export function buildMoodMixes() {
  return MOOD_OPTIONS.map((mood, index) => ({
    id: `mood-${mood.id}`,
    title: `${mood.label} Mix`,
    query: mood.query,
    kind: "search",
      palette: MIX_PALETTES[index % MIX_PALETTES.length],
  }));
}

export function buildCategoryMixes() {
  return PLAYLIST_CATEGORIES.map((category) => {
    const theme = PLAYLIST_THEMES[category];
    return {
      id: `cat-${category}`,
      title: `${category} Mix`,
      query: `${category} music mix`,
      kind: "search",
      palette: paletteFromGradient(theme?.gradient, theme?.accent),
      stamp: "FOR YOU",
    };
  });
}
