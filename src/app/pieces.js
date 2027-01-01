/* Songs in 1 MB pieces, for phones that run out of memory.
 *
 * A 4 MB song unpacks to about a hundred MB of sound, and several times that while the music is taken away.
 * Here the file itself is cut, between two frames of sound so nothing is damaged, into pieces of about 1 MB.
 * Each is unpacked on its own and joined to the one before. Every piece starts a little early (its "lead"): the
 * decoder settles there, and the overlap shows exactly where the piece belongs, to the sample.
 *
 * Cuts M4A/MP4 (AAC), raw AAC, MP3 and WAV. Anything else returns null and is opened whole. */
export const PIECE = 1024 * 1024;

const tag = (d, o) => String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));

/* ---------- where the frames are ---------- */
function* boxes(d, from, to) {
  for (let o = from; o + 8 <= to;) {
    let size = d.getUint32(o), head = 8;
    if (size === 1) { if (o + 16 > to) return; size = Number(d.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
    if (size < head) return;
    yield { type: tag(d, o + 4), at: o + head, end: Math.min(to, o + size), start: o };
    o += size;
  }
}
const inside = (d, box, type) => { for (const b of boxes(d, box.at, box.end)) if (b.type === type) return b; return null; };
const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** The AAC settings inside an esds box: {type, rate index, channels}. */
function aacConfig(d, box) {
  let o = box.at + 4; const end = box.end;
  const size = () => { let n = 0, b; do { b = d.getUint8(o++); n = (n << 7) | (b & 127); } while (b & 128 && o < end); return n; };
  while (o + 2 < end) {
    const t = d.getUint8(o++); const n = size();
    if (t === 3) { const f = d.getUint8(o + 2); o += 3 + (f & 128 ? 2 : 0) + (f & 32 ? 2 : 0); if (f & 64) o += 1 + d.getUint8(o); }
    else if (t === 4) { if (d.getUint8(o) !== 0x40) return null; o += 13; }              // 0x40 = AAC
    else if (t === 5) {
      let bits = 0; for (let i = 0; i < 4; i++) bits = (bits << 8) | (i < n ? d.getUint8(o + i) : 0);
      const take = (at, c) => (bits >>> (32 - at - c)) & ((1 << c) - 1);
      let type = take(0, 5); const ri = take(5, 4), ch = take(9, 4);
      if (type === 5 || type === 29) type = 2;                                              // HE-AAC: the plain core is described first
      return type >= 1 && type <= 4 && ri < 13 && ch >= 1 && ch <= 7 ? { type, ri, ch } : null;
    } else o += n;
  }
  return null;
}
/** M4A/MP4, ordinary or in fragments (what YouTube sends): {frames:[offset, size…], seconds per frame, aac, skip}. */
function readMp4(d) {
  let moov = null; const moofs = [];
  for (const b of boxes(d, 0, d.byteLength)) { if (b.type === 'moov') moov = b; else if (b.type === 'moof') moofs.push(b); }
  if (!moov) return null;
  let track = null;
  for (const t of boxes(d, moov.at, moov.end)) {
    if (t.type !== 'trak') continue;
    const mdia = inside(d, t, 'mdia'), hdlr = mdia && inside(d, mdia, 'hdlr');
    if (hdlr && tag(d, hdlr.at + 8) === 'soun') { track = { t, mdia }; break; }
  }
  if (!track) return null;
  const mdhd = inside(d, track.mdia, 'mdhd'), scale = d.getUint32(mdhd.at + (d.getUint8(mdhd.at) === 1 ? 20 : 12));
  const tkhd = inside(d, track.t, 'tkhd'), id = d.getUint32(tkhd.at + (d.getUint8(tkhd.at) === 1 ? 20 : 12));
  const stbl = inside(d, inside(d, track.mdia, 'minf'), 'stbl'), stsd = inside(d, stbl, 'stsd'), entry = { at: stsd.at + 8, end: stsd.end };
  const mp4a = inside(d, entry, 'mp4a'); if (!mp4a) return null;
  const qt = d.getUint16(mp4a.at + 8), esds = inside(d, { at: mp4a.at + 28 + (qt === 1 ? 16 : qt === 2 ? 36 : 0), end: mp4a.end }, 'esds');
  const aac = esds && aacConfig(d, esds); if (!aac) return null;
  let skip = 0; const edts = inside(d, track.t, 'edts'), elst = edts && inside(d, edts, 'elst');   // the start the player leaves out
  if (elst) { const v = d.getUint8(elst.at), n = d.getUint32(elst.at + 4); for (let i = 0; i < n; i++) { const m = v === 1 ? Number(d.getBigInt64(elst.at + 16 + i * 20)) : d.getInt32(elst.at + 12 + i * 12); if (m >= 0) { skip = m / scale; break; } } }
  const frames = []; let ticks = 0;
  const stsz = inside(d, stbl, 'stsz'), count = stsz ? d.getUint32(stsz.at + 8) : 0;
  if (count) {
    const same = d.getUint32(stsz.at + 4), stsc = inside(d, stbl, 'stsc'), co = inside(d, stbl, 'stco') || inside(d, stbl, 'co64'), wide = co.type === 'co64';
    const chunks = d.getUint32(co.at + 4), runs = d.getUint32(stsc.at + 4); let n = 0;
    for (let r = 0; r < runs; r++) {
      const first = d.getUint32(stsc.at + 8 + r * 12), per = d.getUint32(stsc.at + 12 + r * 12), next = r + 1 < runs ? d.getUint32(stsc.at + 20 + r * 12) : chunks + 1;
      for (let c = first; c < next && n < count; c++) {
        let o = wide ? Number(d.getBigUint64(co.at + 8 + (c - 1) * 8)) : d.getUint32(co.at + 8 + (c - 1) * 4);
        for (let k = 0; k < per && n < count; k++, n++) { const s = same || d.getUint32(stsz.at + 12 + n * 4); frames.push(o, s); o += s; }
      }
    }
    const stts = inside(d, stbl, 'stts'); if (stts && d.getUint32(stts.at + 4)) ticks = d.getUint32(stts.at + 12);
  }
  let trexSize = 0, trexTicks = 0; const mvex = inside(d, moov, 'mvex');
  if (mvex) for (const x of boxes(d, mvex.at, mvex.end)) if (x.type === 'trex' && d.getUint32(x.at + 4) === id) { trexTicks = d.getUint32(x.at + 12); trexSize = d.getUint32(x.at + 16); }
  for (const moof of moofs) for (const traf of boxes(d, moof.at, moof.end)) {
    if (traf.type !== 'traf') continue;
    const h = inside(d, traf, 'tfhd'); if (!h || d.getUint32(h.at + 4) !== id) continue;
    const f = d.getUint32(h.at) & 0xffffff; let o = h.at + 8, base = moof.start, size = trexSize, dur = trexTicks;
    if (f & 1) { base = Number(d.getBigUint64(o)); o += 8; } if (f & 2) o += 4; if (f & 8) { dur = d.getUint32(o); o += 4; } if (f & 16) size = d.getUint32(o);
    let at = base;
    for (const r of boxes(d, traf.at, traf.end)) {
      if (r.type !== 'trun') continue;
      const g = d.getUint32(r.at) & 0xffffff, n = d.getUint32(r.at + 4); let p = r.at + 8;
      if (g & 1) { at = base + d.getInt32(p); p += 4; } if (g & 4) p += 4;
      for (let i = 0; i < n; i++) { let s = size; if (g & 0x100) { dur = d.getUint32(p); p += 4; } if (g & 0x200) { s = d.getUint32(p); p += 4; } if (g & 0x400) p += 4; if (g & 0x800) p += 4; if (!ticks) ticks = dur; frames.push(at, s); at += s; }
    }
  }
  for (let i = 0; i < frames.length; i += 2) if (!frames[i + 1] || frames[i + 1] > 8184 || frames[i] + frames[i + 1] > d.byteLength) return null;
  return frames.length && ticks ? { frames, each: ticks / scale, aac, skip } : null;
}
function readAdts(d, from) {
  const frames = []; let rate = 0;
  for (let o = from; o + 7 < d.byteLength;) {
    if ((d.getUint16(o) & 0xfff6) !== 0xfff0) return null;
    const size = ((d.getUint8(o + 3) & 3) << 11) | (d.getUint8(o + 4) << 3) | (d.getUint8(o + 5) >> 5), r = RATES[(d.getUint8(o + 2) >> 2) & 15];
    if (size < 7 || !r || (rate && r !== rate)) return null; rate = r;
    if (o + size > d.byteLength) break;
    frames.push(o, size); o += size;
  }
  return frames.length > 2 ? { frames, each: 1024 / rate, skip: 0 } : null;
}
const KBPS = { 3: { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] }, 2: { 1: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] } };
function readMp3(d, from) {
  const frames = []; let rate = 0, per = 0;
  for (let o = from; o + 4 < d.byteLength;) {
    const h = d.getUint32(o);
    if (h >>> 21 !== 0x7ff) { if (frames.length > 20) break; return null; }                // tags at the end, or not MP3 after all
    const v = (h >>> 19) & 3, layer = (h >>> 17) & 3, k = (h >>> 12) & 15, ri = (h >>> 10) & 3;
    if (v === 1 || layer !== 1 || !k || k === 15 || ri === 3) return null;
    const r = [44100, 48000, 32000][ri] >> (v === 3 ? 0 : v === 2 ? 1 : 2), n = v === 3 ? 1152 : 576;
    if (rate && r !== rate) return null; rate = r; per = n;
    const size = Math.floor(n / 8 * KBPS[v === 3 ? 3 : 2][1][k] * 1000 / r) + ((h >>> 9) & 1);
    if (o + size > d.byteLength) break;
    frames.push(o, size); o += size;
  }
  if (frames.length < 4) return null;
  const x = frames[0] + 4 + (((d.getUint8(frames[0] + 3) >> 6) === 3) ? (per === 1152 ? 17 : 9) : (per === 1152 ? 32 : 17)), name = tag(d, x); let skip = 0;
  if (name === 'Xing' || name === 'Info') {                                                // a header, not sound; it says how much silence players leave out
    const f = d.getUint32(x + 4), lame = x + 8 + (f & 1 ? 4 : 0) + (f & 2 ? 4 : 0) + (f & 4 ? 100 : 0) + (f & 8 ? 4 : 0);
    if (/^(LAME|Lavc|Lavf)/.test(tag(d, lame))) skip = ((d.getUint8(lame + 21) << 4) | (d.getUint8(lame + 22) >> 4)) + 529;
    frames.splice(0, 2);
  }
  return { frames, each: per / rate, skip: skip / rate };
}

/* ---------- cutting ---------- */
function adtsHead(aac, size) {
  const n = size + 7;
  return [0xff, 0xf1, ((aac.type - 1) << 6) | (aac.ri << 2) | (aac.ch >> 2), ((aac.ch & 3) << 6) | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc];
}
/** Cut a song file. Returns [{blob, lead, seconds}], or null when this kind of file can't be cut.
 *  lead = seconds at the start that repeat the piece before; seconds = new sound in this piece. */
export async function cut(file, { size = PIECE, lead = 0.6, least = 0 } = {}) {
  const head = new DataView(await file.slice(0, 65536).arrayBuffer());
  if (head.byteLength < 64) return null;
  if (tag(head, 0) === 'RIFF' && tag(head, 8) === 'WAVE') return cutWav(file, head, size, lead, least);
  const buf = await file.arrayBuffer(), d = new DataView(buf); let got = null, type = '', wrap = null;
  try {
    if (tag(d, 4) === 'ftyp') { got = readMp4(d); type = 'audio/aac'; wrap = got && got.aac; }
    else {
      const from = tag(d, 0).startsWith('ID3') ? 10 + ((d.getUint8(6) << 21) | (d.getUint8(7) << 14) | (d.getUint8(8) << 7) | d.getUint8(9)) : 0;
      got = readAdts(d, from); type = 'audio/aac';
      if (!got) { got = readMp3(d, from); type = 'audio/mpeg'; }
    }
  } catch { return null; }                                                                 // not laid out as expected: open it whole
  if (!got) return null;
  const { frames, each } = got, n = frames.length / 2, early = Math.ceil(lead / each), out = [];
  for (let a = 0; a < n;) {
    let b = a, bytes = 0;
    while (b < n && (bytes < size || (b - a) * each < least)) bytes += frames[2 * b++ + 1];
    if ((n - b) * each < 2) b = n;                                                           // no scrap at the end
    const from = Math.max(0, a - early), parts = [];
    for (let i = from; i < b; i++) { if (wrap) parts.push(new Uint8Array(adtsHead(wrap, frames[2 * i + 1]))); parts.push(new Uint8Array(buf, frames[2 * i], frames[2 * i + 1])); }
    out.push({ blob: new Blob(parts, { type }), lead: (a - from) * each, seconds: (b - a) * each, skip: a ? 0 : got.skip });
    a = b;
  }
  return out;
}
async function cutWav(file, d, size, lead, least) {
  let fmt = null, at = 0, len = 0;
  for (let o = 12; o + 8 <= d.byteLength;) { const t = tag(d, o), n = d.getUint32(o + 4, true); if (t === 'fmt ') fmt = { at: o, n }; if (t === 'data') { at = o + 8; len = Math.min(n || Infinity, file.size - at); break; } o += 8 + n + (n & 1); }
  if (!fmt || !at || fmt.n < 16) return null;
  const perSec = d.getUint32(fmt.at + 16, true), block = d.getUint16(fmt.at + 20, true); if (!perSec || !block) return null;
  const head = (bytes) => { const h = new DataView(new ArrayBuffer(20 + fmt.n + 8)); 'RIFF'.split('').forEach((c, i) => h.setUint8(i, c.charCodeAt(0))); h.setUint32(4, 20 + fmt.n + bytes, true); 'WAVE'.split('').forEach((c, i) => h.setUint8(8 + i, c.charCodeAt(0))); for (let i = 0; i < 8 + fmt.n; i++) h.setUint8(12 + i, d.getUint8(fmt.at + i)); 'data'.split('').forEach((c, i) => h.setUint8(20 + fmt.n + i, c.charCodeAt(0))); h.setUint32(24 + fmt.n, bytes, true); return h.buffer; };
  const whole = (x) => Math.floor(x / block) * block, step = whole(Math.max(size, least * perSec)), early = whole(lead * perSec), out = [];
  for (let a = 0; a < len;) {
    let b = Math.min(len, a + step); if (len - b < 2 * perSec) b = len;
    const from = Math.max(0, a - early);
    out.push({ blob: new Blob([head(b - from), file.slice(at + from, at + b)], { type: 'audio/wav' }), lead: (a - from) / perSec, seconds: (b - a) / perSec, skip: 0, exact: true });
    a = b;
  }
  return out;
}

/* ---------- joining ---------- */
/** Where does `tail` (the end of what we have) end inside `x`, near `guess`? Returns the index just after it. */
export function findJoin(tail, x, guess, reach) {
  const n = tail.length; let e = 0; for (let i = 0; i < n; i++) e += tail[i] * tail[i];
  if (e / n < 1e-7) return guess;                                                           // silence: nothing to line up, and nothing to hear
  const score = (end, hop) => { let s = 0, m = 0; const o = end - n; for (let i = 0; i < n; i += hop) { const v = x[o + i]; s += v * tail[i]; m += v * v; } return m ? s / Math.sqrt(m) : 0; };
  let best = guess, top = -Infinity;
  for (let k = Math.max(n, guess - reach); k <= Math.min(x.length, guess + reach); k++) { const s = score(k, 4); if (s > top) { top = s; best = k; } }
  let fine = best; top = -Infinity;
  for (let k = Math.max(n, best - 4); k <= Math.min(x.length, best + 4); k++) { const s = score(k, 1); if (s > top) { top = s; fine = k; } }
  return top / Math.sqrt(e) > 0.6 ? fine : guess;
}

/** Pieces → one stretch of sound. Feed it each unpacked piece in order; it says which part is new. */
export class Joiner {
  constructor(rate) { this.rate = rate; this.tail = null; this.end = 0; this.clock = 0; this.going = false; }
  /** ch: [left, right?] of one piece. Returns {from: index where its new sound starts, at: its place in the song}. */
  add(ch, piece) {
    const x = ch[0], r = this.rate; let from = 0;
    if (!this.tail) {
      // Some decoders swallow the first frame of a cut piece. It shows in the length, and everything after it would be early.
      let gone = piece.seconds - x.length / r; if (piece.exact || !(gone >= 0.005 && gone <= 0.12)) gone = 0;
      const start = Math.round((piece.skip - gone) * r); from = Math.min(x.length, Math.max(0, start)); this.end = Math.max(0, -start);
    }
    else { const guess = Math.min(x.length, Math.round(piece.lead * r)); from = piece.exact ? guess : findJoin(this.tail, x, guess, Math.round(r * 0.12)); }
    // Exactly cut pieces go by the clock; rounding each length would add up over a song.
    let at = piece.exact ? Math.round(this.clock * r) : this.end; this.clock += piece.seconds || 0; this.end = at + x.length - from;
    this.tail = x.slice(Math.max(from, x.length - Math.round(r * 0.17)));
    // The last few ms of a piece are rough (nothing comes after them to work with): this piece has them too, so use its own.
    const redo = this.going ? Math.min(from, at, Math.round(r * 0.02)) : 0; this.going = true; from -= redo; at -= redo;
    return { from, at };
  }
}
/** A growing mono track. */
export class Track {
  constructor(seconds, rate) { this.a = new Float32Array(Math.ceil((seconds + 1) * rate)); this.n = 0; }
  put(x, at) { const need = at + x.length; if (need > this.a.length) { const b = new Float32Array(need + 16000); b.set(this.a.subarray(0, this.n)); this.a = b; } this.a.set(x, at); this.n = Math.max(this.n, need); }
  /** Blend x in over what's already there, from one to the other across the overlap. */
  blend(x, at) { const over = Math.max(0, this.n - at); for (let i = 0; i < over && i < x.length; i++) { const w = (i + 1) / (over + 1); x[i] = x[i] * w + this.a[at + i] * (1 - w); } this.put(x, at); }
  done() { return this.a.slice(0, this.n); }
}
