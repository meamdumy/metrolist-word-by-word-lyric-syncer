#!/usr/bin/env python3
"""
YouTube audio helper for Whisper Lyric Fetcher.

Browsers can't fetch audio from YouTube directly, so this small helper does it
on your own computer with yt-dlp and hands the audio to the converter page.
It only listens on 127.0.0.1 (this computer) and only answers the converter page.

Setup (one time):   python -m pip install -U yt-dlp
Run:                python youtube_audio_helper.py
It opens the converter at http://127.0.0.1:47823 (served through this helper, so no
browser can block the two from talking). Paste a YouTube or YouTube Music link there.
Add --no-browser to skip opening a browser window.

Only download audio you have the right to use.
"""
import json
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

VERSION = "2.3.0"
HOST, PORT = "127.0.0.1", int(os.environ.get("WLF_PORT", "47823"))
# The converter page itself, fetched from the public site and served from this helper's address.
SITE = os.environ.get("SRT_SITE", "https://meamdumy.github.io/metrolist-word-by-word-lyric-syncer/")
PAGE_FILES = {"/": ("index.html", "text/html; charset=utf-8"),
              "/index.html": ("index.html", "text/html; charset=utf-8"),
              "/whisper-worker.js": ("whisper-worker.js", "text/javascript; charset=utf-8"),
              # ELYSY / LRCGen vocal separation (a module worker and the two modules it imports)
              "/separator-worker.js": ("separator-worker.js", "text/javascript; charset=utf-8"),
              "/stft.js": ("stft.js", "text/javascript; charset=utf-8"),
              "/onnx-patch.js": ("onnx-patch.js", "text/javascript; charset=utf-8"),
              "/helper/youtube_audio_helper.py": ("helper/youtube_audio_helper.py", "text/x-python; charset=utf-8")}
_site_cache = {}
MAX_SECONDS = 30 * 60
ALLOWED_ORIGINS = re.compile(
    r"^(https://meamdumy\.github\.io|https?://(localhost|127\.0\.0\.1)(:\d+)?)$"
)
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}

try:
    import yt_dlp  # type: ignore
except ImportError:  # pragma: no cover
    print("yt-dlp is not installed. Run:  python -m pip install -U yt-dlp", file=sys.stderr)
    sys.exit(1)

LOCK = threading.Lock()  # one download at a time


def youtube_url(raw):
    try:
        u = urlparse(raw)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or (u.hostname or "").lower() not in YOUTUBE_HOSTS:
        return None
    return raw


def site_file(name):
    """The converter's own files, refreshed from the public site every 10 minutes."""
    hit = _site_cache.get(name)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    try:
        req = urllib.request.Request(SITE + name, headers={"User-Agent": "WhisperLyricHelper/" + VERSION})
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read()
        _site_cache[name] = (time.time(), body)
        return body
    except Exception:  # noqa: BLE001  offline: keep serving the last copy if there is one
        if hit:
            return hit[1]
        raise


def download(url, folder):
    def too_long(info, *, incomplete=False):
        d = info.get("duration")
        if d and d > MAX_SECONDS:
            return f"Longer than {MAX_SECONDS // 60} minutes"
        return None

    opts = {
        # m4a (AAC) plays in every browser; fall back to any audio stream.
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "outtmpl": os.path.join(folder, "audio.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "match_filter": too_long,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
    files = [f for f in os.listdir(folder) if f.startswith("audio.")]
    if not files:
        raise RuntimeError("yt-dlp did not produce an audio file")
    return os.path.join(folder, files[0]), info


class Handler(BaseHTTPRequestHandler):
    server_version = "WhisperLyricHelper/" + VERSION

    def log_message(self, fmt, *args):  # quieter console
        sys.stdout.write("  " + (fmt % args) + "\n")

    def cors(self):
        origin = self.headers.get("Origin", "")
        if ALLOWED_ORIGINS.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Expose-Headers", "X-Title, X-Artist, X-Track, X-Duration")
        return bool(ALLOWED_ORIGINS.match(origin))

    def reply_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path)
        if self.headers.get("Origin") and not ALLOWED_ORIGINS.match(self.headers.get("Origin", "")):
            return self.reply_json(403, {"error": "This helper only answers the Whisper Lyric Fetcher page."})
        if path.path in PAGE_FILES:
            name, ctype = PAGE_FILES[path.path]
            try:
                body = site_file(name)
                if name == "index.html":   # tell the page it's being served by this helper
                    body = body.replace(b"<head>", b'<head>\n<meta name="wlf-helper" content="' + VERSION.encode() + b'">', 1)
            except Exception as err:  # noqa: BLE001
                msg = f"Couldn't load the converter from {SITE} ({err}). Check your internet connection."
                body, ctype = msg.encode(), "text/plain; charset=utf-8"
                self.send_response(502)
            else:
                self.send_response(200)
            self.cors()
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
            return
        if path.path == "/status":
            return self.reply_json(200, {"ok": True, "helper": "whisper-lyric-fetcher", "version": VERSION,
                                         "yt_dlp": getattr(yt_dlp.version, "__version__", "?")})
        if path.path != "/audio":
            return self.reply_json(404, {"error": "Not found"})
        url = youtube_url((parse_qs(path.query).get("url") or [""])[0])
        if not url:
            return self.reply_json(400, {"error": "That isn't a YouTube or YouTube Music link."})
        folder = tempfile.mkdtemp(prefix="whisper-lyric-")
        try:
            with LOCK:
                print(f"Downloading audio: {url}")
                file, info = download(url, folder)
            size = os.path.getsize(file)
            ctype = mimetypes.guess_type(file)[0] or "application/octet-stream"
            if file.endswith(".m4a"):
                ctype = "audio/mp4"
            elif file.endswith(".webm"):
                ctype = "audio/webm"
            self.send_response(200)
            self.cors()
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self.send_header("X-Title", quote(info.get("title") or ""))
            self.send_header("X-Track", quote(info.get("track") or ""))
            self.send_header("X-Artist", quote(info.get("artist") or info.get("creator") or info.get("uploader") or ""))
            self.send_header("X-Duration", str(info.get("duration") or ""))
            self.end_headers()
            with open(file, "rb") as fh:
                shutil.copyfileobj(fh, self.wfile)
            print(f"Sent {size // 1024} KB: {info.get('title')}")
        except yt_dlp.utils.DownloadError as err:
            msg = re.sub(r"\x1b\[[0-9;]*m", "", str(err)).replace("ERROR: ", "")
            self.reply_json(502, {"error": msg[:300]})
        except Exception as err:  # noqa: BLE001
            self.reply_json(500, {"error": str(err)[:300]})
        finally:
            shutil.rmtree(folder, ignore_errors=True)


class Server(ThreadingHTTPServer):
    # On Windows, address reuse lets a second helper silently share the port with the first,
    # and the old one keeps answering. Refuse instead, so "Port is busy" shows up.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def main():
    try:
        server = Server((HOST, PORT), Handler)
    except OSError:
        print(f"Port {PORT} is busy. Is the helper already running?")
        sys.exit(1)
    app = f"http://{HOST}:{PORT}/"
    print(f"Whisper Lyric Fetcher helper {VERSION} is running.")
    print(f"Open {app} and paste a YouTube link. Leave this window open; press Ctrl+C to stop.")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(app)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
