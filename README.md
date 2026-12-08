# SRT Lyric Converter

Turn `.srt` subtitle files, including word-by-word transcriptions, into a timed lyric sheet:

```
[00:00.60] The harbour lights are humming low tonight
[00:05.00] And every boat is drifting home
```

**Live site:** https://meamdumy.github.io/srt-lyric-converter/

## Features

- **Word-by-word files** are grouped into lines at pauses, sentence ends and capitalised words; long lines are cut at their most natural break. Split pieces like `one` + `-trick` are glued back together.
- **Match to the real lyrics.** Search [LRCLIB](https://lrclib.net) from the page, or paste lyrics from Genius or any site. Each lyric line is lined up with the words that were heard, so you keep your file's timing with the correct words.
- **Fix misheard words** rewrites the transcription word by word to match the lyrics, keeping your own line breaks.
- **Hand editing:** click a word to start a new line, join lines, correct spelling, change any line's time, remove lines. Full undo/redo.
- **Shift** every timestamp by ±0.5 s or any amount.
- Several files at once, `.srt` and `.vtt`, UTF-8 / UTF-16 / Windows-1252.
- Everything runs in your browser. Your files are never uploaded; only a lyric search sends the artist and title you type to LRCLIB.

## Development

The page is built from `src/`:

```
node build.js   # writes index.html
node test.js    # runs the converter tests
```
