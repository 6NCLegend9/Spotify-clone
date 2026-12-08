"use client";

import { useEffect, useState } from "react";
import { Download as FiDownload, Link as FiLink, Share2 as FiShare, X as FiX } from "lucide-react";
import { toast } from "react-hot-toast";
import AccessibleDialog from "./AccessibleDialog";
import { cleanTitle } from "@/utils/text";
import { saveFile } from "@/utils/saveFile.mjs";

const WIDTH = 1080, HEIGHT = 1350;
const INK = "#071328", PAPER = "#F2EEE6", TEAL = "#3CC8D8", MUTED = "#A9B8CC";

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function wrap(context, text, maxWidth, maxLines) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width <= maxWidth || !line) { line = next; continue; }
    lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  const used = lines.join(" ").length;
  if (used < text.length && lines.length) {
    let last = lines[lines.length - 1];
    while (last && context.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

function roundedRect(context, x, y, size, radius) {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + size, y, x + size, y + size, radius);
  context.arcTo(x + size, y + size, x, y + size, radius);
  context.arcTo(x, y + size, x, y, radius);
  context.arcTo(x, y, x + size, y, radius);
  context.closePath();
}

// Draws a 4:5 card (the size social stories and feeds accept) with a QR code to the link.
async function renderCard({ title, subtitle, image, url }) {
  const [{ toDataURL }] = await Promise.all([
    import("qrcode"),
    document.fonts?.load?.('700 64px "Shippori Mincho B1"').catch(() => {}),
    document.fonts?.load?.('500 36px "Zen Kaku Gothic New"').catch(() => {}),
  ]);
  const [cover, qr, logo] = await Promise.all([
    loadImage(image),
    loadImage(await toDataURL(url, { width: 240, margin: 1, errorCorrectionLevel: "M", color: { dark: INK, light: PAPER } })),
    loadImage("/icon-192x192.png"),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  const glow = context.createRadialGradient(WIDTH * 0.8, 120, 40, WIDTH * 0.8, 120, 900);
  glow.addColorStop(0, "#0E7385"); glow.addColorStop(1, INK);
  context.fillStyle = glow; context.fillRect(0, 0, WIDTH, HEIGHT);

  const size = 720, x = (WIDTH - size) / 2, y = 120;
  context.save();
  roundedRect(context, x, y, size, 28); context.clip();
  if (cover) {
    // Cover-fit the art into the square, so wide YouTube thumbnails aren't squashed.
    const scale = Math.max(size / cover.width, size / cover.height);
    context.drawImage(cover, x + (size - cover.width * scale) / 2, y + (size - cover.height * scale) / 2, cover.width * scale, cover.height * scale);
  } else {
    context.fillStyle = "#122749"; context.fillRect(x, y, size, size);
    if (logo) context.drawImage(logo, x + size / 2 - 120, y + size / 2 - 120, 240, 240);
  }
  context.restore();

  context.textBaseline = "top";
  context.fillStyle = PAPER;
  context.font = '700 64px "Shippori Mincho B1", serif';
  const titleLines = wrap(context, title, WIDTH - 180, 2);
  titleLines.forEach((line, index) => context.fillText(line, 90, 900 + index * 78));
  context.fillStyle = MUTED;
  context.font = '500 36px "Zen Kaku Gothic New", sans-serif';
  if (subtitle) context.fillText(wrap(context, subtitle, WIDTH - 180, 1)[0] || "", 90, 900 + titleLines.length * 78 + 14);

  if (qr) context.drawImage(qr, 90, HEIGHT - 90 - 200, 200, 200);
  context.fillStyle = PAPER;
  context.font = '500 34px "Zen Kaku Gothic New", sans-serif';
  context.fillText("Scan to listen on", 330, HEIGHT - 90 - 150);
  context.fillStyle = TEAL;
  context.font = '700 58px "Shippori Mincho B1", serif';
  context.fillText("HayKasa", 330, HEIGHT - 90 - 100);

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No image"))), "image/png"));
}

export default function ShareCardDialog({ open, onClose, title, subtitle, image, url, fileName = "haykasa-share" }) {
  const name = cleanTitle(title || "") || "HayKasa";
  const [card, setCard] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false, preview = "";
    setCard(null); setFailed(false);
    renderCard({ title: name, subtitle, image, url })
      // A cover from a site that blocks canvas reads taints the card; draw it without the cover.
      .catch(() => renderCard({ title: name, subtitle, image: "", url }))
      .then((blob) => {
        if (cancelled) return;
        preview = URL.createObjectURL(blob);
        setCard({ blob, preview });
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (preview) URL.revokeObjectURL(preview); };
  }, [open, name, subtitle, image, url]);

  const file = card ? new File([card.blob], `${fileName}.png`, { type: "image/png" }) : null;
  const canShareFile = Boolean(file && typeof navigator !== "undefined" && navigator.canShare?.({ files: [file] }));
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(url); toast.success("Link copied"); }
    catch { toast.error("Couldn’t copy the link. Select it and copy it yourself."); }
  };
  const share = async () => {
    try { await navigator.share({ files: [file], title: name, url }); }
    catch (cause) { if (cause?.name !== "AbortError") toast.error("Sharing didn’t work. Save the image instead."); }
  };
  const save = async () => {
    try { await saveFile(card.blob, `${fileName}.png`); }
    catch { toast.error("The image couldn’t be saved. Try again."); }
  };

  return <AccessibleDialog open={open} onClose={onClose} titleId="share-card-title" panelClassName="w-full max-w-md max-h-[min(92dvh,52rem)] overflow-y-auto rounded-xl bg-[var(--navy-panel)] p-5 text-white shadow-2xl sm:p-6">
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 id="share-card-title" className="text-2xl font-bold">Share</h2>
      <button type="button" onClick={onClose} aria-label="Close" className="icon-btn h-11 w-11"><FiX size="1em" /></button>
    </div>
    <div className="overflow-hidden rounded-lg bg-[var(--navy-raised)]" style={{ aspectRatio: "4 / 5" }}>
      {card ? <img src={card.preview} alt={`Share card for ${name}, with a code that opens it on HayKasa`} className="h-full w-full object-cover" />
        : <p role="status" className="grid h-full place-items-center px-6 text-center text-sm text-[var(--muted)]">{failed ? "The card couldn’t be made. You can still copy the link." : "Making your card…"}</p>}
    </div>
    <div className="mt-5 flex flex-wrap gap-2">
      {canShareFile && <button type="button" onClick={share} className="btn-primary"><FiShare size="1em" aria-hidden="true" /> Share</button>}
      {card && <button type="button" onClick={save} className={canShareFile ? "btn-ghost" : "btn-primary"}><FiDownload size="1em" aria-hidden="true" /> Save image</button>}
      <button type="button" onClick={copyLink} className="btn-ghost"><FiLink size="1em" aria-hidden="true" /> Copy link</button>
    </div>
  </AccessibleDialog>;
}
