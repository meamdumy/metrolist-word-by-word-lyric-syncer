/* Songs: what's in memory, what's undoable, what's saved (IndexedDB, on this device only). */
import * as C from '../core.js';
import * as R from '../rows.js';
import { emit, say } from './base.js';
import { prefs } from './prefs.js';

export const docs = [];
let uid = 0;
const idb = new Promise((res) => {
  let q;
  try { q = indexedDB.open('wlf', 1); } catch { res(null); return; }
  q.onupgradeneeded = () => { q.result.createObjectStore('songs', { keyPath: 'id' }); q.result.createObjectStore('sound', { keyPath: 'id' }); };
  q.onsuccess = () => res(q.result); q.onerror = () => res(null); q.onblocked = () => res(null);
});
const ask = async (store, mode, fn) => {
  const db = await idb; if (!db) return undefined;
  return new Promise((res, rej) => { const t = db.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = t.onabort = () => rej(t.error); });
};

/* doc.state (never changed in place, so undo keeps references):
 *   on: 'heard'|'lyrics'   heard: rows   lyrics: rows|null   match: {label, id, lines, times}|null
 *   offset: seconds        kind: 'word'|'cue'                 found: share of words heard */
export const rowsOf = (d) => (d.state.on === 'lyrics' && d.state.lyrics ? d.state.lyrics : d.state.heard);
export const withRows = (d, rows) => (d.state.on === 'lyrics' && d.state.lyrics ? { lyrics: rows } : { heard: rows });
export const lengthOf = (d) => d.length || Math.max(1, ...rowsOf(d).map(R.endOf)) + d.state.offset + 1;
export const tokensOf = (d, kind) => { d.tok = d.tok || {}; return d.tok[kind] || (d.tok[kind] = C.buildTokens(d.cues, kind)); };

export function makeDoc(o) {
  const cues = o.cues || C.parseSubtitles(o.raw || ''), kind = o.kind || C.detectKind(cues);
  const d = { id: o.id || Date.now().toString(36) + (++uid), title: o.title || 'Untitled', artist: o.artist || '', made: o.made || Date.now(), cues, tok: {}, undo: [], redo: [],
    length: o.length || 0, peaks: o.peaks || null, audio: o.audio || null, hasAudio: !!(o.audio || o.hasAudio), vocals: o.vocals || null, how: o.how || '', lang: o.lang || null, sample: !!o.sample, results: null };
  d.state = o.state || { on: 'heard', heard: o.rows || R.rowsFromTokens(tokensOf(d, kind), kind, prefs), lyrics: null, match: null, offset: 0, kind, found: 0 };
  return d;
}
export function addDoc(d) { docs.unshift(d); emit('docs'); persist(d, true); return d; }
export function removeDoc(d) {
  const i = docs.indexOf(d); if (i < 0) return;
  docs.splice(i, 1); emit('docs');
  const t = setTimeout(() => { ask('songs', 'readwrite', (s) => s.delete(d.id)).catch(() => {}); ask('sound', 'readwrite', (s) => s.delete(d.id)).catch(() => {}); }, 7500);
  say(`Removed ${d.title}`, { act: 'Undo', do: () => { clearTimeout(t); docs.splice(i, 0, d); emit('docs'); persist(d, true); } });
}

/** Change a song. Quick repeats with the same `key` (nudging, tapping) undo as one step. */
export function commit(d, patch, o = {}) {
  const next = { ...d.state, ...patch };
  if (Object.keys(patch).every((k) => patch[k] === d.state[k])) return false;
  const now = Date.now();
  if (!(o.key && d.lastKey === o.key && (o.key === 'tap' || now - d.lastAt < 1500))) { d.undo.push(d.state); if (d.undo.length > 400) d.undo.shift(); }
  d.lastKey = o.key || null; d.lastAt = now;
  d.redo = []; d.state = next;
  persist(d); emit('doc', d);
  if (o.say) say(o.say, { act: 'Undo', do: () => undo(d) });
  return true;
}
export const edit = (d, rows, o) => commit(d, withRows(d, rows), o);
export function undo(d) { if (!d.undo.length) return; d.redo.push(d.state); d.state = d.undo.pop(); d.lastKey = null; persist(d); emit('doc', d); }
export function redo(d) { if (!d.redo.length) return; d.undo.push(d.state); d.state = d.redo.pop(); d.lastKey = null; persist(d); emit('doc', d); }

const KEEP = 150e6;                                // bigger files (long videos) are only held until the page closes
const timers = new Map();
let warned = false;
const failed = () => { if (!warned) { warned = true; say('This browser isn’t letting songs be kept. Save your lyrics before you close the page.', { stay: true }); } };
export function persist(d, sound) {
  if (d.sample) return;
  if (sound) d.saveSound = true;
  clearTimeout(timers.get(d.id));
  timers.set(d.id, setTimeout(() => save(d), 350));
}
async function save(d) {
  clearTimeout(timers.get(d.id)); timers.delete(d.id);
  if (!docs.includes(d)) return;
  const { id, title, artist, made, cues, length, peaks, how, lang, state } = d;
  try {
    const r = await ask('songs', 'readwrite', (s) => s.put({ id, title, artist, made, cues, length, peaks, how, lang, state, hasAudio: !!d.hasAudio && !(d.audio && d.audio.size >= KEEP) }));
    if (r === undefined) return failed();
  } catch { return failed(); }
  if (d.saveSound && d.audio && d.audio.size < KEEP) {
    d.saveSound = false;
    try { await ask('sound', 'readwrite', (s) => s.put({ id, audio: d.audio, vocals: d.vocals ? Int16Array.from(d.vocals, (x) => Math.max(-1, Math.min(1, x)) * 32767) : null })); }
    catch { say('There’s no room to keep this song’s sound. The lyrics are saved.', { stay: true }); }
  }
}
export const flush = () => { for (const d of docs) if (timers.has(d.id)) save(d); };
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

/** The song being worked on, kept until it's done, so it can be tried again if the device gives up partway. */
const TRYING = 'wlf.trying';
export const trying = {
  start(j, pieces) { try { localStorage.setItem(TRYING, JSON.stringify({ title: j.title, url: j.url || '', name: j.name || '', pieces })); } catch { return; } if (j.blob && j.blob.size < KEEP) ask('sound', 'readwrite', (s) => s.put({ id: '~trying', audio: j.blob })).catch(() => {}); },
  stop() { try { localStorage.removeItem(TRYING); } catch { /* nothing kept */ } ask('sound', 'readwrite', (s) => s.delete('~trying')).catch(() => {}); },
  /** What was being worked on when the page died, if it did. */
  async left() { let t; try { t = JSON.parse(localStorage.getItem(TRYING)); localStorage.removeItem(TRYING); } catch { return null; } if (!t) return null; const s = await ask('sound', 'readonly', (x) => x.get('~trying')).catch(() => null); return { ...t, blob: (s && s.audio) || null }; },
};
addEventListener('pagehide', () => { try { localStorage.removeItem(TRYING); } catch { /* fine */ } });     // closed on purpose, not run out of memory

/** The sound is only read from disk when a song is opened. */
export async function loadSound(d) {
  if (d.audio || !d.hasAudio) return d.audio;
  const s = await ask('sound', 'readonly', (x) => x.get(d.id)).catch(() => null);
  if (s && s.audio) { d.audio = s.audio; if (s.vocals) d.vocals = Float32Array.from(s.vocals, (x) => x / 32767); } else d.hasAudio = false;
  return d.audio;
}

export async function restore() {
  const list = (await ask('songs', 'readonly', (s) => s.getAll()).catch(() => null)) || [];
  list.sort((a, b) => b.made - a.made).forEach((o) => { try { docs.push(makeDoc(o)); } catch { /* skip a broken one */ } });
  if (!list.length) fromV2();
  emit('docs');
}

/* ---------- songs from version 2 ---------- */
function fromV2() {
  let old; const K = 'srt-lyric-converter.v1.session';
  try { old = JSON.parse(localStorage.getItem(K)); } catch { return; }
  if (!old || !Array.isArray(old.docs)) return;
  old.docs.forEach((o, n) => {
    try {
      const d = makeDoc({ raw: o.raw, title: String(o.name).replace(/\.(srt|vtt|sbv|txt|lrc)$/i, ''), length: o.audioLen || 0, made: Date.now() - n });
      if (!d.cues.length) return;
      const k = d.state.kind, mine = (o.kinds && o.kinds[k]) || {}, toks = tokensOf(d, k);
      // Hand edits were stored by word number, hand-made line breaks likewise.
      const rows = R.rowsFromTokens(toks, k, prefs).map((r) => ({ ...r, w: r.w.flatMap((w) => (mine.e && mine.e[w.k] !== undefined ? R.setWordText([{ id: '', w: [w] }], 0, 0, mine.e[w.k]).flatMap((x) => x.w) : [w])) })).filter((r) => r.w.length);
      let heard = rows;
      Object.entries(mine.o || {}).forEach(([tok, start]) => {
        const ri = heard.findIndex((r) => r.w.some((w) => w.k === +tok)); if (ri < 0) return;
        const wi = heard[ri].w.findIndex((w) => w.k === +tok);
        if (start && wi > 0) heard = R.splitRow(heard, ri, wi); else if (!start && wi === 0) heard = R.joinRow(heard, ri);
      });
      d.state = { ...d.state, heard, offset: o.offset || 0 };
      const m = o.match;
      if (m && m.lyrics) {
        const a = C.alignLyrics(R.heardWords(heard), m.lyrics, m.times && m.times.length === m.lyrics.length ? m.times : null);
        let ly = R.rowsFromAligned(a.lines);
        if (ly.length === m.lyrics.length) {
          const f = (m.forced && m.forced.lines) || {};
          ly = ly.map((r, i) => (f[i] ? { ...r, src: 'aligned', conf: 1, w: f[i].map((w) => ({ t: w.text, s: w.start, e: w.end, h: true })) } : r));
          Object.entries(m.timeEdits || {}).forEach(([i, t]) => { ly = R.setRowStart(ly, +i, t); });
          ly = ly.filter((_, i) => !(m.removed && m.removed[i]));
        }
        d.state = { ...d.state, lyrics: R.fitBetween(ly), on: m.on === false ? 'heard' : 'lyrics', match: { label: m.label, id: m.resultId || null, lines: m.lyrics, times: m.times || null }, found: a.found / Math.max(1, Math.min(a.heard || a.total, a.total)) };
      }
      docs.push(d); persist(d);
    } catch { /* leave the old copy where it is */ }
  });
  if (docs.length) try { localStorage.setItem(K + '.moved', localStorage.getItem(K)); localStorage.removeItem(K); } catch { /* keep both */ }
}
