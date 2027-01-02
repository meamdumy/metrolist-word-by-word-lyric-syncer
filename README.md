# Whisper Lyric Fetcher

Word-by-word lyrics for Metrolist. Paste a YouTube Music link, get the song's real lyrics with a time on every word, and paste them into Metrolist:

```
[00:00.60] <00:00.60>The <00:00.940>harbour <00:01.390>lights <00:01.730>are <00:01.950>humming
```

**Open it: https://meamdumy.github.io/metrolist-word-by-word-lyric-syncer/**
**Android app: [whisper-lyric-fetcher.apk](https://github.com/meamdumy/metrolist-word-by-word-lyric-syncer/releases/latest/download/whisper-lyric-fetcher.apk)**

Songs are never uploaded. Everything is worked out on your own device. This is made for Metrolist's users, not by Metrolist's makers.

## From Metrolist and back

1. In Metrolist, share the song and copy its link. With the Android app, share it straight to **Lyric Fetcher**.
2. Paste it here. When it's ready, press play: words fill in as they're sung. Press a time to hear that line, or a word to fix it.
3. Press **Copy for Metrolist**. In Metrolist, open the song's lyrics, then ⋯, **Edit**, and paste.

You can also open a song file, open lyrics you already have (`.srt`, `.vtt`, `.lrc`, `.txt`), or type an artist and song to get its lyrics without any sound.

## Where it runs

| | Page | YouTube links | Speed |
|---|---|---|---|
| Windows, Linux, macOS | Chrome, Edge, Firefox, Safari | with the helper below | graphics card where the browser offers it, otherwise every processor core |
| Android | the app, or the page in any browser | built into the app | the same |
| iPhone, iPad | Safari (Share, then Add to Home Screen) | not possible; open a song from Files instead | the same |

**Linux:** Chrome and Chromium often leave the graphics card off. To turn it on, set `chrome://flags/#enable-unsafe-webgpu` and `chrome://flags/#enable-vulkan` to Enabled and restart. Without it the page still works, using every processor core.

**Android app:** download the APK above and open it; Android asks once whether your browser may install apps. It needs Android 8 or newer on a 64-bit phone.

### YouTube on a computer

Browsers can't fetch YouTube's sound, so a small helper does it on your computer. It needs Python 3.10 or newer.

1. Download [`youtube_audio_helper.py`](helper/youtube_audio_helper.py).
2. In the folder you saved it to, run:
   ```
   python3 youtube_audio_helper.py
   ```
   On Windows, that's `python youtube_audio_helper.py`. On Ubuntu, Debian or Mint, run `sudo apt install python3-venv` first.

The first run sets up [yt-dlp](https://github.com/yt-dlp/yt-dlp) in a folder of its own, then opens the page with YouTube working. Later runs keep it up to date. The helper only listens on `127.0.0.1` and only answers this page.

Only work on songs you have the right to use.

## Accuracy

Pick under **Accuracy** on the first page. Models download once and stay on your device.

| Choice | What it does | Download |
|---|---|---|
| Tiny, Base, Small | Whisper on the whole mix, smallest first | 41 to 322 MB |
| Medium, Large v3 Turbo | the same, much better at singing; needs a graphics card | 517, 564 MB |
| LRCGen | takes the music away with UVR MDX-Net, listens, then times every real lyric word on the voice | UVR 67 MB, word timer 95 to 189 MB, plus a Whisper model |
| ELYSY | the same with Demucs v4, stronger and slower | Demucs 166 MB, the rest as above |

The last two follow the methods of [LRCGen](https://github.com/final-wav/LRCGen) and [ELYSY](https://github.com/gabrielxcom/elysy), rebuilt from open MIT-licensed models; they don't contain either tool's code. Words are timed with wav2vec2 the way [WhisperX](https://github.com/m-bain/whisperX) does it, which works for English. Real lyrics come from [LRCLIB](https://lrclib.net), or paste your own.

**Work in small pieces** (on by default on phones) is for devices that run out of memory: the song is cut into pieces of ½ to 8 MB, your choice, worked on one at a time and joined at the end. Opening a 4½-minute song then holds about a third of the sound in memory at once. The result is very nearly the same as doing the song in one go, but not perfectly: a word right at a join may be heard or timed slightly differently, and LRCGen and ELYSY take longer. Those two also need up to 2 GB of free memory for their voice model, however small the pieces, and without a graphics card they can take 10 minutes or more on a phone. If one can't run, the app listens to the whole mix instead and says so. In the Android app they run in a native engine ([ONNX Runtime](https://onnxruntime.ai)), outside the 4 GB and one core a web view is limited to, and listening is shared between up to four listeners side by side. Pieces work for M4A (YouTube), AAC, MP3 and WAV; other files are opened whole.

**Go easy** under *Look* halves the load on your device. Stop ends the work at once, and everything shuts down by itself after the last song.

## Making it yours

Under *Look*: light or dark, eight colour themes or your own, five lyric typefaces, size, spacing and side, and how words light up. Your own list of words to hide or allow, line rules, file name pattern and format are remembered too. Besides Metrolist's format you can save `.lrc`, `.srt` (by line or by word), `.vtt`, `.ass` karaoke, `.ttml` and plain text.

## Development

```
npm ci
npm run build     # src/ → index.html, the two workers, sw.js, manifest
npm test          # the lyric engine
npm run e2e       # the page in Chromium, Firefox and WebKit, computer and phone (npx playwright install first)
```

`src/core.js` reads, groups and matches lyrics; `src/rows.js` is the editable sheet and every output format; `src/app/` is the page; `src/workers/` does the listening. The Android app (`android/`) shows the same page and runs the same helper. GitHub checks every push on Linux, including real listening on a processor, the helper on three systems and the app on an emulator.
