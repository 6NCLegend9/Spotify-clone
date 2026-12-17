import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { resolveRelease } from "../../releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function download(request, { params }) {
  const { platform } = await params;
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  let release;
  try {
    release = await resolveRelease(platform, request, true);
  } catch {
    return new Response(null, { status: 503, headers });
  }
  if (!release) return new Response(null, { status: 404, headers });
  const { localPath, remote, manifest, openStream } = release;
  if (!localPath && !openStream) {
    // The HTTPS file host serves the bytes and handles resumed downloads.
    if (!remote) return new Response(null, { status: 404, headers });
    return new Response(null, { status: 302, headers: { ...headers, Location: remote } });
  }
  const size = manifest.sizeBytes;
  const range = request.headers.get("range");
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    }
    if (!match || start > end) {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": "bytes */" + size } });
    }
    headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
  }
  const body = request.method === "HEAD" ? null
    : Readable.toWeb(openStream ? openStream(start, end) : createReadStream(localPath, { start, end }));
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Type": platform === "ios" ? "application/octet-stream" : "application/vnd.android.package-archive",
      "Content-Disposition": 'attachment; filename="' + manifest.filename + '"',
    },
  });
}

export { download as GET, download as HEAD };
