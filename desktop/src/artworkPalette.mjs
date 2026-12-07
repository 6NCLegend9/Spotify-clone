const ALLOWED_ARTWORK_HOSTS = new Set([
  "i.ytimg.com",
  "yt3.ggpht.com",
  "lh3.googleusercontent.com",
]);

export async function readArtworkBytes(response) {
  const limit = 5 * 1024 * 1024;
  const contentType = response.headers.get("content-type") || "";
  const announcedSize = Number(response.headers.get("content-length") || 0);
  if (!response.ok || !contentType.startsWith("image/") || announcedSize > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Artwork response was not a supported image.");
  }
  if (!response.body) throw new Error("Artwork image was empty.");
  const reader = response.body.getReader();
  // A growing contiguous buffer also bounds overhead for very small chunks.
  let bytes = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      // Check before copying or retaining the chunk. Content-Length is only a
      // hint; compressed and chunked responses must obey the same byte limit.
      if (total > limit) throw new Error("Artwork image was too large.");
      if (total > bytes.length) {
        const expanded = Buffer.allocUnsafe(Math.min(limit, Math.max(total, bytes.length * 2)));
        bytes.copy(expanded, 0, 0, total - value.byteLength);
        bytes = expanded;
      }
      bytes.set(value, total - value.byteLength);
    }
    if (!total) throw new Error("Artwork image was empty.");
    return bytes.subarray(0, total);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function byte(value) {
  return Math.min(255, Math.max(0, Math.round(Number(value) || 0)));
}

export function isAllowedArtworkUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && ALLOWED_ARTWORK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function rgbToHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => byte(value).toString(16).padStart(2, "0")).join("")}`;
}

function luminanceChannel(value) {
  const channel = byte(value) / 255;
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(left, right) {
  const a = 0.2126 * luminanceChannel(left[0])
    + 0.7152 * luminanceChannel(left[1])
    + 0.0722 * luminanceChannel(left[2]);
  const b = 0.2126 * luminanceChannel(right[0])
    + 0.7152 * luminanceChannel(right[1])
    + 0.0722 * luminanceChannel(right[2]);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function saturation(red, green, blue) {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  return max === 0 ? 0 : (max - min) / max;
}

function readableAccent(red, green, blue) {
  let next = [byte(red), byte(green), byte(blue)];
  const darkSurface = [2, 8, 19];
  for (let attempts = 0; attempts < 8 && contrastRatio(next, darkSurface) < 4.5; attempts += 1) {
    next = next.map((value) => byte(value + (255 - value) * 0.18));
  }
  return next;
}

export function accentFromBitmap(bitmap, { fallback = "#0E7385" } = {}) {
  if (!Buffer.isBuffer(bitmap) || bitmap.length < 4) return fallback;
  const buckets = new Map();
  for (let index = 0; index + 3 < bitmap.length; index += 16) {
    const blue = bitmap[index];
    const green = bitmap[index + 1];
    const red = bitmap[index + 2];
    const alpha = bitmap[index + 3];
    if (alpha < 180) continue;
    const brightness = (red + green + blue) / (3 * 255);
    const colorSaturation = saturation(red, green, blue);
    if (brightness < 0.12 || brightness > 0.94 || colorSaturation < 0.18) continue;
    const quantized = [red, green, blue].map((value) => Math.round(value / 32) * 32);
    const key = quantized.join(",");
    const current = buckets.get(key) || { count: 0, score: 0, rgb: quantized };
    current.count += 1;
    current.score += colorSaturation * (0.65 + brightness);
    buckets.set(key, current);
  }
  const candidates = [...buckets.values()].sort(
    (left, right) => (right.count * right.score) - (left.count * left.score),
  );
  if (candidates.length === 0) return fallback;
  return rgbToHex(...readableAccent(...candidates[0].rgb));
}

export function foregroundForAccent(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  if (!match) return "#040A18";
  const rgb = match.slice(1).map((value) => Number.parseInt(value, 16));
  return contrastRatio(rgb, [4, 10, 24]) >= 4.5 ? "#040A18" : "#ffffff";
}
