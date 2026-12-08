#!/usr/bin/env python3
"""
YouTube audio helper for SRT Lyric Converter.

Browsers can't fetch audio from YouTube directly, so this small helper does it
on your own computer with yt-dlp and hands the audio to the converter page.
It only listens on 127.0.0.1 (this computer) and only answers the converter page.

Setup (one time):   python -m pip install -U yt-dlp
Run:                python youtube_audio_helper.py
Then paste a YouTube or YouTube Music link into the converter page.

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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

VERSION = "2.0.0"
HOST, PORT = "127.0.0.1", 47823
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
    server_version = "SRTLyricHelper/" + VERSION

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
            return self.reply_json(403, {"error": "This helper only answers the SRT Lyric Converter page."})
        if path.path == "/status":
            return self.reply_json(200, {"ok": True, "helper": "srt-lyric-converter", "version": VERSION,
                                         "yt_dlp": getattr(yt_dlp.version, "__version__", "?")})
        if path.path != "/audio":
            return self.reply_json(404, {"error": "Not found"})
        url = youtube_url((parse_qs(path.query).get("url") or [""])[0])
        if not url:
            return self.reply_json(400, {"error": "That isn't a YouTube or YouTube Music link."})
        folder = tempfile.mkdtemp(prefix="srt-lyric-")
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


def main():
    try:
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        print(f"Port {PORT} is busy. Is the helper already running?")
        sys.exit(1)
    print(f"SRT Lyric Converter helper {VERSION} is running on http://{HOST}:{PORT}")
    print("Leave this window open and paste a YouTube link into the converter page. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
