# Whisper Lyric Fetcher

Turn a YouTube link, a song file or an `.srt` subtitle file into lyrics with a time on every line and every word (enhanced LRC):

```
[00:00.60] <00:00.60>The <00:00.940>harbour <00:01.390>lights <00:01.730>are <00:01.950>humming <00:02.470>low <00:02.730>tonight
[00:05.00] <00:05.00>And <00:05.240>every <00:05.560>boat <00:05.850>is <00:06.040>drifting <00:06.510>home
```

Prefer a time on each line only? Pick *A time on each line only* under Output:

```
[00:00.60] The harbour lights are humming low tonight
```

**Live site:** https://meamdumy.github.io/metrolist-word-by-word-lyric-syncer/

The site also opens `.lrc` files, word-timed or not, so you can load a lyric file, fix it and save it again.

**Clean versions:** turn on *Censor curse words* under Output to mask them in the sheet and in every download, either as `f**k` (first and last letter kept) or `****`. Only whole words are masked, so words like "class" or "Scunthorpe" are left alone, and lyric matching still uses the real words.

## What's new in v2

- **Whisper in your browser.** Drop a song (MP3, M4A, WAV, FLAC, OGG or a video) and Whisper writes down every sung word with its time. It runs on your graphics card through WebGPU, or on the processor where WebGPU isn't available. Nothing is uploaded.
  | Model | Download (WebGPU) | Notes |
  |---|---|---|
  | Tiny | ~60 MB | fastest, rough on singing |
  | Base | ~110 MB | fast |
  | Small | ~320 MB | good balance |
  | Medium | ~520 MB | graphics card only |
  | Large v3 Turbo | ~560 MB | best for singing, graphics card only (the default when your card supports it) |

  Models download once and are cached by the browser.
- **YouTube links.** Paste a YouTube or YouTube Music link and the whole pipeline runs by itself: get the audio, transcribe, find the lyrics, line everything up. Browsers can't download from YouTube, so this uses a small helper on your own computer (see below).
- **Whisper + LRCLIB together.** Whisper struggles to hear vocals over loud music. When the lyrics on [LRCLIB](https://lrclib.net) are time-synced, lines Whisper couldn't hear take LRCLIB's timing, shifted to match your recording using the lines Whisper did hear. Every line gets a time.
- **.srt downloads:** one subtitle per line, or word by word (the real lyric words, each with its sung time).

## YouTube helper (one time setup)

1. Install [Python](https://www.python.org/downloads/), then yt-dlp:
   ```
   python -m pip install -U yt-dlp
   ```
2. Download [`helper/youtube_audio_helper.py`](helper/youtube_audio_helper.py) and run it:
   ```
   python youtube_audio_helper.py
   ```
3. It opens the converter at **http://127.0.0.1:47823**. Paste your link there and leave the helper's window open.

Why that address? Browsers increasingly block websites from talking to programs on your own computer. The helper serves this same converter page from its own address, so the two can always talk. (The GitHub site also tries to reach the helper directly, which works where the browser allows it.)

The helper only listens on `127.0.0.1` (your own computer) and only answers this converter. Prefer not to run it? Download the audio yourself and drop the file on the page:

```
yt-dlp -f "bestaudio[ext=m4a]/bestaudio" -o "%(title)s.%(ext)s" "LINK"
```

Only download audio you have the right to use.

## Everything else

- **Word-by-word `.srt` files** are grouped into lines at pauses, sentence ends and capitalised words; long lines are cut at their most natural break.
- **Match to the real lyrics** by searching LRCLIB from the page, or paste lyrics from Genius or any site (plain or `[mm:ss.xx]` synced).
- **Fix misheard words** rewrites the transcription word by word to match the lyrics, keeping your own line breaks.
- **Hand editing:** split and join lines, fix words, change any line's time, remove lines, shift every timestamp. Full undo/redo, and your work is kept in the browser between visits.

## Development

```
node build.js   # writes index.html and whisper-worker.js from src/
node test.js    # runs the converter tests
```
