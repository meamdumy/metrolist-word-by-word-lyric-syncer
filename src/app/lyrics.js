/* The real lyrics, from LRCLIB (free, no account). */
import * as C from '../core.js';

export async function find(query, signal) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
  if (signal) signal.addEventListener('abort', () => ctl.abort());
  try {
    const r = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(query), { signal: ctl.signal });
    if (!r.ok) throw new Error(r.status === 429 ? 'LRCLIB is busy. Try again in a minute.' : `LRCLIB answered with error ${r.status}.`);
    const list = await r.json();
    return (Array.isArray(list) ? list : []).filter((x) => !x.instrumental && (x.plainLyrics || x.syncedLyrics)).slice(0, 25).map((x) => {
      const syn = x.syncedLyrics ? C.parseSynced(x.syncedLyrics) : null;
      // Entries from videos repeat themselves: "Artist - Song", by "Video • Artist".
      const artist = (x.artistName || 'Unknown artist').replace(/^(Video|Song)\s*[•·]\s*/i, ''), name = x.trackName || 'Untitled';
      const title = name.toLowerCase().startsWith(artist.toLowerCase() + ' - ') ? name.slice(artist.length + 3) : name;
      return { id: x.id, title, artist, album: x.albumName || '', length: x.duration || 0, lines: syn ? syn.lines : C.parseLyrics(x.plainLyrics), times: syn ? syn.times : null };
    }).filter((x) => x.lines.length);
  } catch (e) {
    if (signal && signal.aborted) throw e;
    throw new Error(e.name === 'AbortError' ? 'LRCLIB took too long to answer. Try again.' : e instanceof TypeError ? 'LRCLIB can’t be reached. Check your connection.' : e.message);
  } finally { clearTimeout(t); }
}
const once = (list) => { const seen = new Set(); return list.filter((c) => { const k = [`${c.title}|${c.artist}`.toLowerCase(), c.lines.map(C.normWord).join('|') + !!c.times]; const old = k.some((x) => seen.has(x)); k.forEach((x) => seen.add(x)); return !old; }); };

/** Best first: explains what was heard, is as long as the recording, has times, is the more complete text. */
export function rank(list, heard, length) {
  return once(list.map((c) => {
    const a = C.alignLyrics(heard, c.lines, c.times);
    return { ...c, fit: Math.min(1, a.found / Math.max(1, Math.min(a.heard, a.total * 1.5))), found: a.found / Math.max(1, Math.min(a.heard || a.total, a.total)), near: !c.length || !length || Math.abs(c.length - length) <= 4, words: a.total };
  }).sort((a, b) => Math.round(b.fit * 10) - Math.round(a.fit * 10) || b.near - a.near || !!b.times - !!a.times || b.words - a.words));
}
/** With nothing heard, all there is to go on is the name. Lyrics with times come first. */
export function rankByName(list, query) {
  const q = new Set(query.split(/\s+/).map(C.normWord).filter(Boolean));
  const hit = (c) => { const w = `${c.title} ${c.artist}`.split(/\s+/).map(C.normWord).filter(Boolean); return w.filter((x) => q.has(x)).length / Math.max(q.size, w.length * .7); };
  return once(list.map((c) => ({ ...c, hit: hit(c) })).sort((a, b) => Math.round(b.hit * 5) - Math.round(a.hit * 5) || !!b.times - !!a.times));
}

export function cleanName(name) {
  return String(name || '').replace(/\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|webm|mp4|mov|mkv|wma|aiff?|srt|vtt|sbv|txt|lrc)$/i, '')
    .replace(/\s*[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|music|mv|explicit|edited|words|lines)[^)\]]*[)\]]/ig, '')
    .replace(/_+/g, ' ').replace(/^(?:0\d|\d{1,2}(?=\s*[.-]))[\s.-]+(?=\D)/, '').replace(/\s+/g, ' ').trim();
}
/** "Artist - Title" → both parts. */
export function nameParts(name) {
  const n = cleanName(name), m = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(n);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: n || 'Untitled' };
}
