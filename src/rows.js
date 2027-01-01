/* The lyric sheet: an array of rows, each row a list of timed words. Every function here is pure:
 * it returns new rows and never changes the ones it was given, so undo is just keeping the old array.
 *
 * Row  = { id, w: [Word], src: 'heard'|'aligned'|'lrclib'|'guess'|'file', conf: 0..1, ok?: true, hand?: true }
 * Word = { t: text, s: start, e: end, k?: token index, kk?: [tokens glued on], x?: true (edited by hand) }
 *   ok   = the user said this line is right        hand = its time was set by hand (the aligner leaves it alone)
 */
import { autoBreaks, censorWord, normWord, formatStamp, wordStamp, toSrt, srtTime, parseSubtitles, detectKind, buildTokens, DEFAULTS } from './core.js';

let seq = 0;
const session = Math.random().toString(36).slice(2, 7);
export const newId = () => session + (++seq).toString(36);

const round = (t) => Math.round(Math.max(0, t) * 1000) / 1000;
const STRAY = /^[,.;:!?…)\]"”]+$/u;
const PER_WORD = 0.35;                 // seconds given to a word nobody has timed

export const startOf = (row) => (row.w.length ? row.w[0].s : 0);
export const endOf = (row) => (row.w.length ? Math.max(...row.w.map((w) => w.e)) : 0);
export const plainText = (row) => row.w.map((w) => w.t).join(' ');

/* ---------- making rows ---------- */

/** Words → lines. `before` keeps hand edits when the line rules change. */
export function rowsFromTokens(tokens, kind, rules, before) {
  const br = autoBreaks(tokens, kind, rules);
  const kept = new Map();
  let present = null;
  if (before) {
    present = new Set();
    for (const r of before) for (const w of r.w) {
      if (w.k === undefined) continue;
      present.add(w.k); (w.kk || []).forEach((k) => present.add(k));
      if (w.x) kept.set(w.k, (kept.get(w.k) || []).concat(w));
    }
  }
  const rows = [];
  let row = null;
  tokens.forEach((tok, i) => {
    if (br[i] || !row) { row = { id: newId(), w: [], src: kind === 'word' ? 'heard' : 'file', conf: 1 }; rows.push(row); }
    if (present && !present.has(i)) return;
    if (kept.has(i)) { row.w.push(...kept.get(i)); return; }
    const last = row.w[row.w.length - 1];
    if (last && STRAY.test(tok.text)) {
      row.w[row.w.length - 1] = { ...last, t: last.t + tok.text, e: Math.max(last.e, tok.end), kk: (last.kk || []).concat(i) };
      return;
    }
    row.w.push({ t: tok.text, s: tok.start, e: tok.end, k: i });
  });
  return rows.filter((r) => r.w.length);
}

/** Result of alignLyrics() → rows. */
export function rowsFromAligned(lines) {
  return lines.map((L) => ({
    id: newId(), src: L.source || 'guess', conf: L.conf || 0,
    w: L.wordTimes.length
      ? L.wordTimes.map((w) => ({ t: w.text, s: round(w.start), e: round(w.end), ...(w.heard ? { h: true } : {}) }))
      : [{ t: L.text, s: round(L.start), e: round(L.end) }],
  })).filter((r) => r.w.length && r.w.some((w) => w.t));
}

/** Plain lyrics with no times at all: three seconds a line until someone taps them in. */
export function rowsFromPlain(lines) {
  return lines.map((text, i) => ({ id: newId(), src: 'guess', conf: 0, w: spread(text.split(/\s+/).filter(Boolean), i * 3, i * 3 + 2.6) }));
}

export function heardWords(rows) {
  return rows.flatMap((r) => r.w).filter((w) => w.t.trim()).map((w) => ({ text: w.t, start: w.s, end: w.e }));
}

/** Put lyricFixes() results (keyed by heard-word index) into the rows. */
export function applyFixes(rows, texts) {
  let n = -1;
  return rows.map((r) => {
    let changed = false;
    const w = r.w.flatMap((x) => {
      if (!x.t.trim()) return [x];
      n++;
      if (texts[n] === undefined) return [x];
      changed = true;
      return splitWord(x, texts[n]);
    });
    return changed ? { ...r, w } : r;
  }).filter((r) => r.w.length);
}

function spread(texts, from, to) {
  const total = texts.reduce((n, t) => n + t.length + 1, 0) || 1;
  let acc = 0;
  return texts.map((t) => {
    const s = from + (to - from) * acc / total; acc += t.length + 1;
    return { t, s: round(s), e: round(from + (to - from) * acc / total) };
  });
}
/** New text for a word. Several words share its time; nothing removes it. */
function splitWord(word, text) {
  const parts = String(text).split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  if (parts.length === 1) return [{ ...word, t: parts[0], x: true }];
  return spread(parts, word.s, Math.max(word.e, word.s + 0.12 * parts.length)).map((w, i) => ({ ...w, ...(word.k !== undefined ? { k: word.k } : {}), x: true, ...(i ? {} : { s: word.s }) }));
}

/* ---------- editing ---------- */
const edit = (rows, i, fn) => rows.map((r, n) => (n === i ? fn(r) : r));

export function setWordText(rows, ri, wi, text) {
  const row = rows[ri];
  const w = row.w.flatMap((x, n) => (n === wi ? splitWord(x, text) : [x]));
  return w.length ? edit(rows, ri, (r) => ({ ...r, w })) : rows.filter((_, n) => n !== ri);
}
export const removeWord = (rows, ri, wi) => setWordText(rows, ri, wi, '');

/** Move one word. It can't pass its neighbours in the same line. */
export function setWordStart(rows, ri, wi, t) {
  return edit(rows, ri, (r) => {
    const lo = wi > 0 ? r.w[wi - 1].s + 0.01 : 0, hi = wi + 1 < r.w.length ? r.w[wi + 1].s - 0.01 : Infinity;
    const s = round(Math.min(Math.max(t, lo), Math.max(lo, hi))), old = r.w[wi];
    const w = r.w.slice();
    w[wi] = { ...old, s, e: round(Math.max(s + 0.05, Math.min(hi, old.e + (wi + 1 < r.w.length ? 0 : s - old.s)))), x: true };
    if (wi > 0 && w[wi - 1].e > s) w[wi - 1] = { ...w[wi - 1], e: s };
    return { ...r, w, hand: true, ok: true };
  });
}

/** Move whole lines: this one, or this one and everything after it. */
export function shiftRows(rows, ri, by, andAfter) {
  const least = Math.min(...rows.filter((_, n) => n === ri || (andAfter && n > ri)).map(startOf));
  const d = Math.max(by, -least);
  return rows.map((r, n) => (n === ri || (andAfter && n > ri)
    ? { ...r, hand: true, ok: n === ri ? true : r.ok, w: r.w.map((w) => ({ ...w, s: round(w.s + d), e: round(w.e + d), x: true })) } : r));
}
export const setRowStart = (rows, ri, t) => shiftRows(rows, ri, t - startOf(rows[ri]), false);

export function splitRow(rows, ri, wi) {
  const r = rows[ri];
  if (wi <= 0 || wi >= r.w.length) return rows;
  return [...rows.slice(0, ri), { ...r, w: r.w.slice(0, wi) }, { ...r, id: newId(), w: r.w.slice(wi) }, ...rows.slice(ri + 1)];
}
export function joinRow(rows, ri) {
  if (ri <= 0) return rows;
  const a = rows[ri - 1], b = rows[ri];
  const rank = { guess: 0, lrclib: 1, heard: 2, file: 3, aligned: 4 };
  return [...rows.slice(0, ri - 1), { ...a, w: a.w.concat(b.w), src: rank[a.src] < rank[b.src] ? a.src : b.src, conf: Math.min(a.conf, b.conf) }, ...rows.slice(ri + 1)];
}
export const removeRow = (rows, ri) => rows.filter((_, n) => n !== ri);

export function addRow(rows, ri, text, at) {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  const prev = rows[ri], next = rows[ri + 1];
  const from = at != null ? at : prev ? endOf(prev) + 0.1 : 0;
  const to = Math.min(from + PER_WORD * words.length, next && startOf(next) > from ? startOf(next) : Infinity);
  return [...rows.slice(0, ri + 1), { id: newId(), src: 'guess', conf: 0, ok: true, hand: at != null, w: spread(words, from, to).map((w) => ({ ...w, x: true })) }, ...rows.slice(ri + 1)];
}

/** Retype a whole line. Words that stay keep their times; new ones are timed from their neighbours. */
export function setRowText(rows, ri, text) {
  const neu = text.split(/\s+/).filter(Boolean), row = rows[ri], old = row.w;
  if (!neu.length) return removeRow(rows, ri);
  if (neu.join(' ') === plainText(row)) return rows;
  const a = old.map((w) => normWord(w.t)), b = neu.map(normWord), n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, oi = 0, nj = 0;
  const flush = (oEnd, nEnd) => {
    const from = old.slice(oi, oEnd), to = neu.slice(nj, nEnd);
    if (!to.length) return;
    if (from.length === to.length) { to.forEach((t, k) => out.push({ ...from[k], t, x: true })); return; }
    const left = from.length ? from[0].s : out.length ? out[out.length - 1].e : Math.max(0, startOf(row) - PER_WORD * to.length);
    const right = oEnd < n ? old[oEnd].s : from.length ? from[from.length - 1].e : left + PER_WORD * to.length;
    spread(to, left, Math.max(right, left + 0.05 * to.length)).forEach((w, k) => out.push({ ...w, x: true, ...(from.length ? { k: from[Math.min(k, from.length - 1)].k } : {}) }));
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) { flush(i, j); out.push({ ...old[i], t: neu[j], x: old[i].x || old[i].t !== neu[j] || undefined }); i++; j++; oi = i; nj = j; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  flush(n, m);
  return edit(rows, ri, (r) => ({ ...r, w: out.map(clean) }));
}
const clean = (w) => { const o = { ...w }; for (const k in o) if (o[k] === undefined) delete o[k]; return o; };

export const markOk = (rows, ri) => edit(rows, ri, (r) => ({ ...r, ok: true }));

/** Which lines deserve a second look, and why. */
export function problems(rows) {
  const out = [];
  rows.forEach((r, i) => {
    const before = i ? startOf(rows[i - 1]) : -1;
    if (i && startOf(r) < before - 0.001) { out.push({ i, why: 'order' }); return; }
    if (r.ok) return;
    if (r.src === 'guess') out.push({ i, why: 'guess' });
    else if (r.src === 'heard' && r.conf < 0.5) out.push({ i, why: 'unsure' });
  });
  return out;
}

/* ---------- lining lines up on the vocals (WhisperX's word aligner does the listening) ---------- */

/** Lines are searched from just before their current time to just after the next line starts. */
export function alignWindows(rows) {
  return rows.map((r, i) => {
    if (r.hand) return { text: '', start: 0, end: 0 };
    const base = startOf(r), nx = rows[i + 1] ? startOf(rows[i + 1]) : null, s = Math.max(0, base - 0.6);
    const e = nx != null && nx > base ? nx + 0.4 : base + 0.6 * Math.max(1, r.w.length) + 2;
    return { text: plainText(r), start: s, end: Math.max(e, s + 1) };
  });
}
function accept(res, into) {
  (res || []).forEach((ws, i) => {
    if (!ws || !ws.length) return;
    const sc = ws.filter((w) => typeof w.score === 'number');
    if (sc.length && sc.reduce((a, w) => a + w.score, 0) / sc.length < 0.15) return;   // not found in the vocals
    into[i] = ws.map((w) => ({ t: w.text, s: w.start, e: w.end }));
  });
  return into;
}
/** Longest run of lines that stay in order (ties: the one that moved lines least). A line that breaks the
 *  order latched onto a similar word elsewhere. */
function inOrder(found, rows) {
  const order = Object.keys(found).map(Number).sort((a, b) => a - b), best = [], cost = [], prev = [];
  const moved = (i) => Math.abs(found[i][0].s - startOf(rows[i]));
  const better = (n, c, n2, c2) => n > n2 || (n === n2 && c < c2);
  order.forEach((bi, j) => {
    best[j] = 1; cost[j] = moved(bi); prev[j] = -1;
    for (let i = 0; i < j; i++) {
      const A = found[order[i]], c = cost[i] + moved(bi);
      if (found[bi][0].s >= A[A.length - 1].s - 0.05 && better(best[i] + 1, c, best[j], cost[j])) { best[j] = best[i] + 1; cost[j] = c; prev[j] = i; }
    }
  });
  let end = -1;
  best.forEach((b, k) => { if (end < 0 || better(b, cost[k], best[end], cost[end])) end = k; });
  const kept = {};
  for (let q = end; q >= 0; q = prev[q]) kept[order[q]] = found[order[q]];
  return kept;
}
/** listen(windows) → word times per line. Returns {rows, count}. */
export async function alignRows(rows, duration, listen) {
  const windows = alignWindows(rows);
  let found = accept(await listen(windows), {});
  // Whisper heard these words too. If the two disagree by more than a second for most of the line,
  // the aligner picked the wrong spot: look again near where Whisper heard it.
  const heardAt = (r) => r.w.filter((w) => w.h);
  rows.forEach((r, i) => {
    const f = found[i];
    if (!f || f.length !== r.w.length) return;
    const d = r.w.map((w, k) => (w.h ? f[k].s - w.s : null)).filter((x) => x !== null).sort((a, b) => a - b);
    if (d.length >= 2 && Math.abs(d[d.length >> 1]) > 1) delete found[i];
  });
  found = inOrder(found, rows);
  const retry = windows.map((win, i) => {
    const none = { text: '', start: 0, end: 0 };
    if (found[i] || !win.text) return none;
    let p = i - 1, n = i + 1;
    while (p >= 0 && !found[p]) p--;
    while (n < rows.length && !found[n]) n++;
    let s = p >= 0 ? found[p][found[p].length - 1].e : win.start, e = n < rows.length ? found[n][0].s : Math.min(duration, win.end + 2);
    const h = heardAt(rows[i]);
    if (h.length >= 2) { s = Math.max(s, h[0].s - 0.8); e = Math.min(e, h[h.length - 1].e + 0.8); }
    return e - s >= 0.3 ? { text: win.text, start: s, end: e } : none;
  });
  if (retry.some((r) => r.text)) found = inOrder(accept(await listen(retry), { ...found }), rows);

  let prevStart = -1, prevLast = -1;
  const out = rows.map((r, i) => {
    let row = r;
    if (found[i] && found[i][0].s >= prevStart - 0.05) {
      row = { ...r, src: 'aligned', conf: 1, w: found[i].map((w) => ({ t: w.t, s: round(w.s), e: round(w.e), h: true })) };
    } else if (!r.hand && prevLast >= 0 && startOf(r) < prevLast + 0.05) {
      const d = prevLast + 0.05 - startOf(r);                 // don't start inside the line before
      row = { ...r, w: r.w.map((w) => ({ ...w, s: round(w.s + d), e: round(w.e + d) })) };
    }
    prevStart = startOf(row); prevLast = row.w[row.w.length - 1].s;
    return row;
  });
  return { rows: fitBetween(out), count: Object.keys(found).length };
}
/** No word may run into the next line: squeeze it in before the next line starts. */
export function fitBetween(rows) {
  return rows.map((r, i) => {
    const nx = rows[i + 1];
    if (!nx || r.hand || r.w.length < 2) return r;
    const a = startOf(r), stop = startOf(nx) - 0.03, last = r.w[r.w.length - 1].s;
    if (last <= stop || stop <= a) return r;
    const k = (stop - a) / (last - a), at = (t) => round(a + (t - a) * k);
    return { ...r, w: r.w.map((w, n) => ({ ...w, s: at(w.s), e: n + 1 < r.w.length ? at(w.e) : Math.min(w.e, startOf(nx)) })) };
  });
}

/* ---------- how a line is written out ---------- */
export function displayWords(words, style) {
  const s = { ...DEFAULTS, ...style }, out = words.map((w) => w.t);
  if (s.trimPunct && out.length) out[out.length - 1] = out[out.length - 1].replace(/[\s,;:–—-]+$/u, '');
  if (s.capitalize && out.length) out[0] = out[0].replace(/^(["“'(¿¡]*)(\p{Ll})/u, (_, a, c) => a + c.toUpperCase());
  return s.censor ? out.map((t) => censorWord(t, s.censorStyle)) : out;
}

/** Rows → finished lines: offset added, words cleaned up, times never running backwards inside a line. */
export function finish(rows, style, offset = 0) {
  return rows.map((r) => {
    const text = displayWords(r.w, style);
    let prev = 0;
    const words = r.w.map((w, i) => {
      const start = Math.max(prev, w.s + offset, 0); prev = start;
      return { text: text[i], start, end: Math.max(start + 0.02, w.e + offset) };
    }).filter((w) => w.text);
    words.forEach((w, i) => { if (words[i + 1]) w.end = Math.min(w.end, Math.max(w.start + 0.01, words[i + 1].start)); });
    return words.length ? { start: words[0].start, end: words[words.length - 1].end, words, text: words.map((w) => w.text).join(' ') } : null;
  }).filter(Boolean);
}

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const vttTime = (t) => srtTime(t).replace(',', '.');
const assTime = (t) => { const c = Math.round(Math.max(0, t) * 100); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };

function lrc(lines, style, wordTimes, info) {
  const head = style.tags && info ? [info.title && `[ti:${info.title}]`, info.artist && `[ar:${info.artist}]`, info.length && `[length:${formatStamp(info.length, 2).slice(1, -1)}]`].filter(Boolean) : [];
  return head.concat(lines.map((l) => {
    const stamp = formatStamp(l.start, style.precision);
    if (!wordTimes) return `${stamp} ${l.text}`;
    return stamp + ' ' + l.words.map((w, k) => (k ? wordStamp(w.start) : `<${stamp.slice(1, -1)}>`) + w.text).join(' ');
  })).join('\n') + '\n';
}
const clip = (lines) => lines.map((l, i) => ({ ...l, end: lines[i + 1] && lines[i + 1].start > l.start ? Math.min(Math.max(l.end, l.start + 0.3), lines[i + 1].start) : Math.max(l.end, l.start + 0.3) }));

export const FORMATS = {
  words: { name: 'For Metrolist', ext: 'txt', note: 'Every word timed, the same text Copy for Metrolist gives you.', make: (l, s, i) => lrc(l, s, true, i) },
  lines: { name: 'Line times only', ext: 'lrc', note: 'Plain LRC, for almost any music player.', make: (l, s, i) => lrc(l, s, false, i) },
  srt: { name: 'Subtitles, one per line', ext: 'srt', note: 'For video players and editors.', make: (l) => toSrt(l) },
  srtw: { name: 'Subtitles, word by word', ext: 'srt', tag: 'words', note: 'One subtitle per sung word.', make: (l) => toSrt(l.flatMap((x) => x.words)) },
  ass: { name: 'Karaoke subtitles', ext: 'ass', note: 'Words fill in as they’re sung (Aegisub, mpv, VLC).', make: (lines, s, info) => [
    '[Script Info]', `Title: ${(info && info.title) || 'Lyrics'}`, 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Lyrics,Arial,72,&H0042C5F4,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,1,2,60,60,70,1', '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].concat(clip(lines).map((l) => `Dialogue: 0,${assTime(l.start)},${assTime(l.end)},Lyrics,,0,0,0,,` + l.words.map((w, k) => {
    const until = k + 1 < l.words.length ? l.words[k + 1].start : l.end;
    return `{\\kf${Math.max(1, Math.round((until - w.start) * 100))}}${w.text.replace(/[{}]/g, '')}`;
  }).join(' '))).join('\n') + '\n' },
  vtt: { name: 'Web captions', ext: 'vtt', note: 'WebVTT with a time on every word.', make: (lines) => 'WEBVTT\n\n' + clip(lines).map((l) => `${vttTime(l.start)} --> ${vttTime(l.end)}\n` + l.words.map((w, k) => (k ? `<${vttTime(w.start)}>` : '') + w.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join(' ') + '\n').join('\n') },
  ttml: { name: 'TTML', ext: 'ttml', note: 'Word-timed XML, the kind Apple Music uses.', make: (lines, s, info) => `<?xml version="1.0" encoding="UTF-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">\n  <head><metadata>${info && info.title ? `<ttm:title>${xml(info.title)}</ttm:title>` : ''}</metadata></head>\n  <body>\n    <div>\n` +
    clip(lines).map((l) => `      <p begin="${vttTime(l.start)}" end="${vttTime(l.end)}">` + l.words.map((w) => `<span begin="${vttTime(w.start)}" end="${vttTime(Math.min(w.end, l.end))}">${xml(w.text)}</span>`).join(' ') + '</p>').join('\n') + '\n    </div>\n  </body>\n</tt>\n' },
  plain: { name: 'Just the words', ext: 'txt', tag: 'plain', note: 'No times at all.', make: (l) => l.map((x) => x.text).join('\n') + '\n' },
};
export function write(format, rows, style, offset, info) {
  return FORMATS[format].make(finish(rows, style, offset), { ...DEFAULTS, ...style }, info);
}

/** One-shot conversion, for tests and scripts. */
export function convert(raw, s = {}) {
  const cues = parseSubtitles(raw), kind = s.kind && s.kind !== 'auto' ? s.kind : detectKind(cues);
  return write(s.wordTimes === false ? 'lines' : 'words', rowsFromTokens(buildTokens(cues, kind), kind, s), s, s.offset || 0);
}
