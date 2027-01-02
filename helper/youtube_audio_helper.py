#!/usr/bin/env python3
"""
YouTube helper for Whisper Lyric Fetcher (Windows, Linux, macOS; also runs inside the Android app).

Browsers can't fetch YouTube's sound, so this small program does it on your own computer with
yt-dlp and hands the sound to the page. It only listens on 127.0.0.1 (this computer) and only
answers the Whisper Lyric Fetcher page.

Run it:   python3 youtube_audio_helper.py        (on Windows: python youtube_audio_helper.py)

The first run sets up yt-dlp in a folder of its own, so nothing else on the system is touched,
then the page opens. Later runs keep yt-dlp up to date. To remove it all, delete this file and
the folder it prints with --where.

Options:  --no-browser   don't open the page       --where   print the folder it uses
Only download songs you have the right to use.
"""
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

VERSION = "3.1.0"
HOST, PORT = "127.0.0.1", int(os.environ.get("WLF_PORT", "47823"))
SITE = os.environ.get("SRT_SITE", "https://meamdumy.github.io/metrolist-word-by-word-lyric-syncer/")
ORIGINS = re.compile(r"^(https://meamdumy\.github\.io|https?://(localhost|127\.0\.0\.1)(:\d+)?)$")
YOUTUBE = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
MAX_SECONDS = 30 * 60
UPDATE_EVERY = 5 * 24 * 3600            # YouTube changes often, and yt-dlp follows it
LOCK = threading.Lock()                 # one download at a time
folder = None                           # the page's own files, when they are on this device (the Android app)
engine = None                           # the JavaScript engine the Android app brings along
native = None                           # …and its native model runner: {"run": object, "folder": Path, "key": str}
MODELS = {"elysy-2": 200_000_000, "lrcgen-1": 100_000_000}      # the only files it takes, and their largest size


# ---------- its own little home ----------
def home():
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "whisper-lyric-helper"


def venv_python():
    return home() / "env" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def stop(msg):
    print("\n" + msg, file=sys.stderr)
    if os.name == "nt" and sys.stdin and sys.stdin.isatty() and "PROMPT" not in os.environ:
        input("Press Enter to close.")   # started with a double click: keep the message readable
    sys.exit(1)


def set_up():
    """Run from a private environment that has yt-dlp. Returns only once that's the case."""
    if sys.version_info < (3, 10):
        stop(f"This needs Python 3.10 or newer, and this is {sys.version.split()[0]}.\nGet a newer one from https://www.python.org/downloads/")
    py, mark = venv_python(), home() / "updated"
    inside = Path(sys.prefix).resolve() == (home() / "env").resolve()
    if not inside:
        try:
            import yt_dlp  # noqa: F401   already there (a system package, or installed by hand): use it as it is
            return
        except ImportError:
            pass
        if not py.exists():
            print("First run: setting up (about a minute, once)...")
            shutil.rmtree(home() / "env", ignore_errors=True)
            home().mkdir(parents=True, exist_ok=True)
            if subprocess.run([sys.executable, "-m", "venv", str(home() / "env")], capture_output=True, text=True).returncode:
                shutil.rmtree(home() / "env", ignore_errors=True)
                stop("Python can't make its own folder yet. On Ubuntu, Debian or Mint, run this and try again:\n\n    sudo apt install python3-venv")
        sys.exit(subprocess.call([str(py), os.path.abspath(__file__), *sys.argv[1:]]))
    old = not mark.exists() or time.time() - mark.stat().st_mtime > UPDATE_EVERY
    try:
        import yt_dlp  # noqa: F401
        have = True
    except ImportError:
        have = False
    if old or not have:
        print("Getting yt-dlp..." if not have else "Checking for a newer yt-dlp...")
        r = subprocess.run([sys.executable, "-m", "pip", "install", "-U", "--disable-pip-version-check", "-q", "yt-dlp[default]"], capture_output=True, text=True)
        if r.returncode == 0:
            mark.touch()
        elif not have:
            stop("yt-dlp couldn't be downloaded. Check your internet connection and try again.\n" + r.stderr.strip()[-400:])


# ---------- the page ----------
_pages = {}


def page_file(name):
    """One of the page's files: from this device if it's here, otherwise from the site (kept for offline use)."""
    if folder:
        return (Path(folder) / name).read_bytes()
    hit = _pages.get(name)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    kept = home() / "page" / name
    try:
        req = urllib.request.Request(SITE + quote(name), headers={"User-Agent": "WhisperLyricHelper/" + VERSION})
        with urllib.request.urlopen(req, timeout=15) as r:
            body = r.read()
        try:
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_bytes(body)
        except OSError:
            pass
    except urllib.error.HTTPError as err:
        if err.code == 404:
            raise FileNotFoundError(name) from err
        body = kept.read_bytes() if kept.exists() else None
    except OSError:
        body = kept.read_bytes() if kept.exists() else None
    if body is None:
        raise ConnectionError("no connection")
    _pages[name] = (time.time(), body)
    return body


# ---------- the sound ----------
def youtube_url(raw):
    try:
        u = urlparse(raw)
    except ValueError:
        return None
    return raw if u.scheme in ("http", "https") and (u.hostname or "").lower() in YOUTUBE else None


def download(url, where):
    import yt_dlp

    def too_long(info, *, incomplete=False):
        d = info.get("duration")
        return f"That's longer than {MAX_SECONDS // 60} minutes." if d and d > MAX_SECONDS else ("That's a live stream." if info.get("is_live") else None)

    opts = {
        "format": "bestaudio[ext=m4a]/bestaudio/best",      # m4a plays in every browser
        "outtmpl": os.path.join(where, "audio.%(ext)s"), "noplaylist": True, "quiet": True, "no_warnings": True, "noprogress": True,
        "match_filter": too_long, "retries": 5, "socket_timeout": 20, "cachedir": False,
        "js_runtimes": {n: {} for n in ("deno", "node", "bun") if n == "deno" or shutil.which(n)},
    }
    if engine:
        opts["js_runtimes"] = {"quickjs": {"path": engine}}
    # YouTube now and then refuses a download it allows a second later, or refuses one kind of player only.
    for attempt, players in enumerate((None, None, ["default", "-android_vr"], None)):
        if players:
            opts["extractor_args"] = {"youtube": {"player_client": players}}
        try:
            with yt_dlp.YoutubeDL(opts) as y:
                info = y.extract_info(url, download=True)
            break
        except yt_dlp.utils.DownloadError as err:
            opts.pop("extractor_args", None)
            if attempt == 3 or not re.search(r"403|reloaded|timed out|reset|Requested format|IncompleteRead", str(err)):
                raise
            time.sleep(0.8 * (attempt + 1))
    files = [f for f in os.listdir(where) if f.startswith("audio.") and not f.endswith(".part")]
    if not files:
        raise RuntimeError(too_long(info or {}) or "YouTube didn't give any sound for that link.")
    return os.path.join(where, files[0]), info


def plain(err):
    """yt-dlp's messages, in words that help."""
    msg = re.sub(r"\x1b\[[0-9;]*m", "", str(err)).replace("ERROR: ", "")
    for sign, say in (
        ("not a bot", "YouTube is asking this connection to prove it isn't a robot. Wait a while, or try another network."),
        ("Private video", "That video is private."), ("age", "That video needs a signed-in, adult account."),
        ("not available in your country", "That song isn't available in your country."), ("Premium", "That song needs YouTube Premium."),
        ("Video unavailable", "That video isn't available any more."),
        ("getaddrinfo", "There's no internet connection."), ("resolve", "There's no internet connection."), ("unreachable", "There's no internet connection."),
        ("HTTP Error 403", "YouTube refused the download. Start the helper again so it can update itself."),
    ):
        if re.search(rf"\b{re.escape(sign)}", msg):
            return say
    return re.sub(r"^\[[^\]]+\]\s*[\w-]+:\s*", "", msg)[:300]


class Handler(BaseHTTPRequestHandler):
    server_version = "WhisperLyricHelper/" + VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def send(self, code, body, ctype, extra=()):
        self.send_response(code)
        origin = self.headers.get("Origin", "")
        if ORIGINS.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Expose-Headers", "X-Title, X-Artist, X-Track, X-Duration, X-Dims")
        self.send_header("Vary", "Origin")
        # These let the page use every processor core.
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Content-Type", ctype)
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in extra:
            self.send_header(k, v)
        if body is not None:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body is not None and self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code, obj):
        self.send(code, json.dumps(obj).encode(), "application/json", [("Cache-Control", "no-store")])

    def allowed(self):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        origin = self.headers.get("Origin")
        return host in ("127.0.0.1", "localhost") and (not origin or bool(ORIGINS.match(origin)))

    def do_OPTIONS(self):
        if not self.allowed():
            return self.json(403, {"error": "This helper only answers the Whisper Lyric Fetcher page."})
        self.send(204, b"", "text/plain", [("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS"), ("Access-Control-Allow-Headers", "*")])

    # ---------- the Android app's native model runner ----------
    def do_POST(self):
        import hmac
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        size = int(self.headers.get("Content-Length") or 0)
        if not (native and self.allowed() and hmac.compare_digest(self.headers.get("X-Key", ""), native["key"])):
            self.close_connection = True
            return self.json(404, {"error": "Not found"})
        name = q.get("model", "")
        try:
            if u.path not in ("/engine/close", "/engine/clear") and (name not in MODELS or size > MODELS[name]):
                raise ValueError("unknown model")
            file = native["folder"] / (name or "none")
            if u.path == "/engine/model":                       # keep a model the page has downloaded
                native["folder"].mkdir(parents=True, exist_ok=True)
                part, left = file.with_suffix(".part"), size
                with open(part, "wb") as out:
                    while left:
                        data = self.rfile.read(min(left, 1 << 20))
                        if not data:
                            raise ConnectionError("the model stopped arriving")
                        out.write(data)
                        left -= len(data)
                for old in native["folder"].glob(name.rsplit("-", 1)[0] + "-*"):
                    if old != part:
                        old.unlink()
                part.replace(file)
                return self.json(200, {"ok": True})
            data = self.rfile.read(size)
            if u.path == "/engine/open":
                if not file.exists():
                    return self.json(200, {"ok": False, "missing": True})
                native["run"].load(str(file), q.get("plain") == "1", q.get("gentle") == "1")
                return self.json(200, {"ok": True, "cores": native["run"].cores()})
            if u.path == "/engine/step":
                from java import jarray, jbyte, jint, jlong
                from java.lang import String
                want = json.loads(q["want"])
                dims = jarray(jarray(jlong))([[] for _ in want])
                got = native["run"].run(jarray(jbyte)(data), jarray(jlong)(json.loads(q["shape"])), jarray(String)([w[0] for w in want]),
                                        jarray(jint)([w[1] for w in want]), jarray(jint)([w[2] for w in want]), dims)
                return self.send(200, bytes(got), "application/octet-stream", [("Cache-Control", "no-store"), ("X-Dims", json.dumps([list(d) for d in dims]))])
            if u.path == "/engine/close":
                native["run"].close()
                return self.json(200, {"ok": True})
            if u.path == "/engine/clear":
                native["run"].close()
                shutil.rmtree(native["folder"], ignore_errors=True)
                return self.json(200, {"ok": True})
            return self.json(404, {"error": "Not found"})
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as err:  # noqa: BLE001
            print("Engine:", err, flush=True)
            self.close_connection = True
            self.json(500, {"error": str(err)[:300]})

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.allowed():
            return self.json(403, {"error": "This helper only answers the Whisper Lyric Fetcher page."})
        u = urlparse(self.path)
        if u.path == "/status":
            return self.json(200, {"ok": True, "helper": "whisper-lyric-fetcher", "version": VERSION})
        if u.path == "/audio":
            return self.audio((parse_qs(u.query).get("url") or [""])[0])
        name = unquote(u.path).lstrip("/") or "index.html"
        if not re.fullmatch(r"(?:[\w-]+/)?[\w-]+(?:\.[\w-]+)+", name):
            return self.json(404, {"error": "Not found"})
        try:
            body = page_file(name)
        except FileNotFoundError:
            return self.json(404, {"error": "Not found"})
        except ConnectionError:
            return self.send(502, b"The page couldn't be loaded. Check your internet connection, then reload.", "text/plain; charset=utf-8")
        if name == "index.html":
            body = body.replace(b"<head>", b'<head><meta name="wlf-helper" content="' + VERSION.encode() + b'">', 1)
        ctype = {"js": "text/javascript; charset=utf-8", "html": "text/html; charset=utf-8", "woff2": "font/woff2", "webmanifest": "application/manifest+json", "py": "text/x-python; charset=utf-8", "svg": "image/svg+xml"}.get(name.rsplit(".", 1)[1]) or mimetypes.guess_type(name)[0] or "application/octet-stream"
        self.send(200, body, ctype, [("Cache-Control", "no-cache")])

    def audio(self, raw):
        url = youtube_url(raw)
        if not url:
            return self.json(400, {"error": "That isn't a YouTube or YouTube Music link."})
        where = tempfile.mkdtemp(prefix="whisper-lyric-")
        started = False
        try:
            with LOCK:
                print("Getting", url, flush=True)
                file, info = download(url, where)
            size, ext = os.path.getsize(file), file.rsplit(".", 1)[-1]
            ctype = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm", "opus": "audio/ogg"}.get(ext, "application/octet-stream")
            head = {"X-Title": info.get("title"), "X-Track": info.get("track"), "X-Artist": info.get("artist") or info.get("creator") or info.get("uploader"), "X-Duration": info.get("duration")}
            started = True
            self.send(200, None, ctype, [("Content-Length", str(size)), ("Cache-Control", "no-store")] + [(k, quote(str(v or ""))) for k, v in head.items()])
            with open(file, "rb") as fh:
                shutil.copyfileobj(fh, self.wfile)
            print("Done:", info.get("title"), flush=True)
        except (BrokenPipeError, ConnectionResetError):
            pass                                            # the page stopped waiting
        except Exception as err:  # noqa: BLE001
            print("Failed:", plain(err), flush=True)
            if not started:
                self.json(502, {"error": plain(err)})
        finally:
            shutil.rmtree(where, ignore_errors=True)


class Server(ThreadingHTTPServer):
    # On Windows, address reuse would let a second helper silently share the port with an old one.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def newest(where):
    """Used by the Android app: fetch a newer yt-dlp from PyPI (checked against its published hash) for next time."""
    import hashlib
    import importlib.metadata
    where = Path(where)
    where.mkdir(parents=True, exist_ok=True)
    mark = where / "checked"
    if mark.exists() and time.time() - mark.stat().st_mtime < UPDATE_EVERY / 5:
        return

    def pypi(name, version=""):
        with urllib.request.urlopen(f"https://pypi.org/pypi/{name}/{version + '/' if version else ''}json", timeout=20) as r:
            return json.load(r)

    top = pypi("yt-dlp")
    version = top["info"]["version"]
    try:
        have = importlib.metadata.version("yt-dlp")
    except importlib.metadata.PackageNotFoundError:
        have = ""
    wanted = [top]
    for need in top["info"]["requires_dist"] or []:
        m = re.match(r"yt-dlp-ejs==([\w.]+)", need)
        if m:
            wanted.append(pypi("yt-dlp-ejs", m[1]))
            break
    if tuple(map(int, re.findall(r"\d+", version))) > tuple(map(int, re.findall(r"\d+", have))):
        fresh = []
        for meta in wanted:
            wheel = next(u for u in meta["urls"] if u["filename"].endswith("none-any.whl"))
            with urllib.request.urlopen(wheel["url"], timeout=60) as r:
                data = r.read()
            if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
                raise ValueError("The update didn't match its published hash.")
            fresh.append((wheel["filename"], data))
        for old in where.glob("*.whl"):
            old.unlink()
        for name, data in fresh:
            (where / name).write_bytes(data)
    mark.touch()


def serve(site_folder=None, port=PORT, js=None, updates=None, runner=None, models=None, key=""):
    """Used by the Android app: answer in the background, with the page's files from site_folder."""
    global folder, engine, native
    folder, engine = site_folder, js
    native = {"run": runner, "folder": Path(models), "key": key} if runner and key else None
    if updates:
        sys.path[:0] = [str(w) for w in Path(updates).glob("*.whl")]

        def look():
            try:
                newest(updates)
            except Exception as err:  # noqa: BLE001   no connection, or PyPI is down: the built-in one still works
                print("No yt-dlp update:", err)
        threading.Thread(target=look, daemon=True).start()
    server = Server((HOST, port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def main():
    if "--where" in sys.argv:
        print(home())
        return
    set_up()
    address = f"http://{HOST}:{PORT}/"
    try:
        server = Server((HOST, PORT), Handler)
    except OSError:
        stop(f"Something is already using port {PORT}. If that's another copy of this helper, just open {address}")
    print(f"\nThe YouTube helper is running (version {VERSION}).\nOpen {address} and paste a link there.\nLeave this window open. Press Ctrl+C to stop.\n", flush=True)
    if "--no-browser" not in sys.argv:
        import webbrowser
        threading.Timer(0.6, lambda: webbrowser.open(address)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
