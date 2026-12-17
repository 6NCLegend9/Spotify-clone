"""Private, on-demand iPhone HLS playback for one catalog over Tailscale Serve.

Run with the media-service virtualenv on the Windows PC. No cloud credentials,
provider sessions, public listener, persistent media files or URL logs are used.
"""
import argparse
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import sqlite3
import ssl
import subprocess
import sys
import threading
import time
from urllib.parse import urljoin, urlsplit

import httpx

HLS = "application/vnd.apple.mpegurl"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TTL = 3600
MAX_STREAMS = 12
MAX_SEGMENT = 16 * 1024 * 1024
PORT = 9443


def ts(*cmd):
    raw = subprocess.check_output(["tailscale", *cmd, "--json"], timeout=10,
                                  stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
    return json.loads(raw)


def check_url(url):
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.port not in (None, 443) or parts.username
            or parts.password or not (parts.hostname or "").endswith(".googlevideo.com")):
        raise ValueError("invalid origin")
    return url


def resolve(video):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video):
        raise ValueError("invalid ID")
    cmd = [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist",
           "--no-cache-dir", "--compat-options", "no-certifi", "--js-runtimes", "node",
           "--socket-timeout", "10", "--retries", "0", "--extractor-retries", "0",
           "--skip-download", "--dump-single-json", "https://www.youtube.com/watch?v=" + video]
    proc = subprocess.run(cmd, timeout=40, capture_output=True, creationflags=NO_WINDOW)
    if proc.returncode:
        raise ValueError("source unavailable")
    info = json.loads(proc.stdout)
    if (info.get("id") != video or info.get("is_live") or info.get("age_limit", 0) >= 18
            or not 0 < (info.get("duration") or 0) <= 1800):
        raise ValueError("unsupported item")
    for fmt in info.get("formats", []):
        if (fmt.get("manifest_url") and str(fmt.get("protocol")).startswith("m3u8")
                and str(fmt.get("vcodec")).startswith("avc") and not fmt.get("has_drm")):
            headers = {k: v for k, v in fmt.get("http_headers", {}).items()
                       if k.lower() in ("user-agent", "accept-language")}
            return check_url(fmt["manifest_url"]), headers
    raise ValueError("no HLS video")


class Stream:
    def __init__(self, video, client):
        self.video = video
        self.client = client
        self.created = time.monotonic()
        self.resources = {}
        self.playlists = {}
        self.lock = threading.RLock()
        self.master, self.headers = resolve(video)
        self.playlist("index.m3u8")

    def fetch(self, url, limit):
        for _ in range(4):
            with self.client.stream("GET", check_url(url), headers=self.headers) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers["location"])
                    continue
                response.raise_for_status()
                data = bytearray()
                for block in response.iter_bytes(65536):
                    if len(data) + len(block) > limit:
                        raise ValueError("oversized resource")
                    data.extend(block)
                if not data:
                    raise ValueError("empty resource")
                return bytes(data)
        raise ValueError("upstream redirect limit")

    def resource(self, url, ext):
        # Only the server may create a reference. No upstream URLs reach the device.
        check_url(url)
        name = hashlib.sha256(url.encode()).hexdigest()[:32] + ext
        if len(self.resources) >= 10000:
            raise ValueError("too many resources")
        self.resources[name] = url
        return name

    def playlist(self, name):
        with self.lock:
            if name in self.playlists:
                return self.playlists[name]
            master = name == "index.m3u8"
            url = self.master if master else self.resources[name]
            raw = self.fetch(url, 2 * 1024 * 1024).decode("utf-8-sig")
            if not raw.startswith("#EXTM3U") or "#EXT-X-KEY" in raw or "#EXT-X-SESSION-KEY" in raw:
                raise ValueError("unsupported playlist")
            lines = raw.splitlines()
            out = ["#EXTM3U"]
            if master:
                variants = []
                groups = set()
                for i, line in enumerate(lines):
                    if not line.startswith("#EXT-X-STREAM-INF:"):
                        continue
                    if "avc1." not in line or "mp4a." not in line:
                        continue
                    size = re.search(r"RESOLUTION=\d+x(\d+)", line)
                    if not size or int(size[1]) > 720:
                        continue
                    audio = re.search(r'AUDIO="([^"]+)"', line)
                    if audio:
                        groups.add(audio[1])
                    line = re.sub(r',(?:SUBTITLES="[^"]+"|YT-[A-Z-]+=[^,]+)', '', line)
                    variants += [line, self.resource(urljoin(url, lines[i + 1]), ".m3u8")]
                if not variants:
                    raise ValueError("no compatible video")
                for line in lines:
                    if not line.startswith("#EXT-X-MEDIA:") or "TYPE=AUDIO" not in line:
                        continue
                    group = re.search(r'GROUP-ID="([^"]+)"', line)
                    if group and group[1] in groups:
                        line = re.sub(r',YT-[A-Z-]+=[^,]+', '', line)
                        out.append(re.sub(r'URI="([^"]+)"', lambda m: 'URI="' +
                                          self.resource(urljoin(url, m[1]), ".m3u8") + '"', line))
                out.extend(variants)
            else:
                if "#EXT-X-ENDLIST" not in raw:
                    raise ValueError("only on-demand playlists supported")
                for line in lines[1:]:
                    if not line:
                        continue
                    if line.startswith("#EXT-X-MAP:"):
                        line = re.sub(r'URI="([^"]+)"', lambda m: 'URI="' +
                                      self.resource(urljoin(url, m[1]), ".mp4") + '"', line)
                    elif not line.startswith("#"):
                        line = self.resource(urljoin(url, line), ".ts")
                    out.append(line)
            body = ("\n".join(out) + "\n").encode()
            if b"://" in body:
                raise ValueError("unresolved playlist URL")
            self.playlists[name] = body
            return body

    def get(self, name):
        if name.endswith(".m3u8"):
            return self.playlist(name), HLS
        data = self.fetch(self.resources[name], MAX_SEGMENT)
        if data[4:8] in (b"ftyp", b"moof", b"styp"):
            return data, "video/mp4"
        if data[:1] == b"\xff" or data[:3] == b"ID3":
            return data, "audio/aac"
        return data, "video/mp2t"


class Library:
    def __init__(self, catalog):
        self.uri = catalog.resolve(strict=True).as_uri() + "?mode=ro&immutable=1"
        self.client = httpx.Client(verify=ssl.create_default_context(), timeout=16, follow_redirects=False)
        self.items = {}
        self.lock = threading.Lock()
        self.limits = threading.BoundedSemaphore(12)

    def open(self, video, name):
        with self.lock:
            now = time.monotonic()
            self.items = {k: v for k, v in self.items.items() if now - v.created < TTL}
            if video not in self.items:
                if name != "index.m3u8":
                    raise KeyError()
                db = sqlite3.connect(self.uri, uri=True)
                try:
                    if not db.execute("SELECT 1 FROM songs WHERE id=?", (video,)).fetchone():
                        raise KeyError()
                finally:
                    db.close()
                if len(self.items) >= MAX_STREAMS:
                    del self.items[next(iter(self.items))]
                self.items[video] = Stream(video, self.client)
            value = self.items.pop(video)
            self.items[video] = value
            return value


class Request(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass  # Do not persist listening history or credentials.

    def do_HEAD(self):
        self.respond(False)

    def do_GET(self):
        self.respond(True)

    def respond(self, send):
        identity = self.headers.get("Tailscale-User-Login", "").casefold()
        addr = self.headers.get("X-Forwarded-For", "").split(",")[-1].strip()
        if identity != self.server.owner or addr not in self.server.addresses:
            self.send_error(403)
            return
        match = re.fullmatch(r"/play/([a-zA-Z0-9_-]{11})/(index\.m3u8|[a-f0-9]{32}\.(?:m3u8|mp4|ts))", self.path)
        if not match:
            self.send_error(404)
            return
        library = self.server.library
        if not library.limits.acquire(blocking=False):
            self.send_error(503)
            return
        try:
            try:
                video, name = match.groups()
                data, mime = library.open(video, name).get(name)
            except KeyError:
                self.send_error(404)
                return
            except Exception as exc:
                print("Playback unavailable", type(exc).__name__, flush=True)
                self.send_error(502)
                return
            size = len(data)
            a, b = 0, size - 1
            part = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
            if part:
                a, b = int(part[1]), min(b, int(part[2] or b))
                if b < a:
                    self.send_error(416)
                    return
            self.send_response(206 if part else 200)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Content-Length", str(b - a + 1))
            self.send_header("Accept-Ranges", "bytes")
            if part:
                self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
            self.end_headers()
            if send:
                self.wfile.write(data[a:b + 1])
        except (OSError, TimeoutError):
            pass
        finally:
            library.limits.release()


def launch(state, catalog, device="iOS"):
    ready = state / "ready"
    if ready.exists():
        port = ready.read_text().strip()
        config = json.dumps(ts("serve", "status"))
        if port.isdigit() and f'"http://127.0.0.1:{port}"' in config and f":{PORT}" in config:
            print("HeyKasa private playback is already running.")
            return
        # Windows can restart before the foreground Serve process clears its marker.
        ready.unlink(missing_ok=True)
    catalog = catalog.resolve(strict=True)
    cmd = [sys.executable, "-u", "-m", "app.iphone", "--catalog", str(catalog), "--state", str(state), "--device", device]
    with (state / "media.log").open("w") as out, (state / "media.err").open("w") as err:
        child = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                 creationflags=NO_WINDOW)
    for _ in range(80):
        if child.poll() is not None:
            break
        if ready.exists():
            print("HeyKasa is ready. Keep this PC awake and Tailscale connected.")
            return
        time.sleep(.3)
    raise SystemExit(f"Check Tailscale on your PC and {device} device. Details in {state / 'media.err'}")


def main():
    global PORT
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--action", choices=("start", "stop", "run"), default="run")
    parser.add_argument("--device", choices=("iOS", "android"), default="iOS")
    args = parser.parse_args()
    PORT = 9445 if args.device == "android" else 9443
    state = args.state.resolve()
    state.mkdir(parents=True, exist_ok=True)
    if args.action == "stop":
        (state / "stop").touch()
        print("Requested a stop for the private player.")
        return
    if args.action == "start":
        launch(state, args.catalog, args.device)
        return
    status = ts("status")
    me = status["Self"]
    host = me["DNSName"].rstrip(".")
    user = me["UserID"]
    phones = [p for p in status["Peer"].values() if p.get("OS") == args.device
              and p.get("Online") and p["UserID"] == user]
    if len(phones) != 1 or host not in status.get("CertDomains", []):
        raise SystemExit(f"Connect one {args.device} phone on this Tailscale account and enable HTTPS.")
    if re.search(rf'(?::|"){PORT}"', json.dumps(ts("serve", "status"))):
        raise SystemExit("Private playback port already in use.")
    server = ThreadingHTTPServer(("127.0.0.1", 0), Request)
    server.library = Library(args.catalog)
    server.owner = status["User"][str(user)]["LoginName"].casefold()
    server.addresses = set(me["TailscaleIPs"] + phones[0]["TailscaleIPs"])
    target = "http://127.0.0.1:" + str(server.server_port)
    (state / "stop").unlink(missing_ok=True)
    proxy = subprocess.Popen(["tailscale", "serve", "--https=" + str(PORT), "--yes", target],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
    try:
        for _ in range(30):
            if proxy.poll() is not None:
                raise SystemExit("Private proxy failed")
            config = ts("serve", "status")
            if target in json.dumps(config) and not (config.get("AllowFunnel") or {}).get(f"{host}:{PORT}"):
                break
            time.sleep(.4)
        else:
            raise SystemExit("Private proxy unavailable")
        server.timeout = 1
        (state / "ready").write_text(str(server.server_port))
        while proxy.poll() is None and not (state / "stop").exists():
            server.handle_request()
    finally:
        (state / "ready").unlink(missing_ok=True)
        if proxy.poll() is None:
            proxy.terminate()
            proxy.wait(timeout=10)
        server.server_close()
        server.library.client.close()


if __name__ == "__main__":
    main()
