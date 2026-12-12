export function mixBackground(palette = {}) {
  const from = palette.from || "#122749";
  const via = palette.via || from;
  const to = palette.to || "#0E7385";
  return `linear-gradient(rgb(3 8 20 / 40%), rgb(3 8 20 / 40%)), linear-gradient(145deg, ${from} 0%, ${via} 52%, ${to} 100%)`;
}
