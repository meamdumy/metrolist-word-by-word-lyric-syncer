/* Playing the song. Without its sound, a silent clock runs instead, so the words can still be checked and tapped. */
import { $, clock, emit, on, say } from './base.js';
import { prefs, setPref } from './prefs.js';
import { rowsOf, lengthOf, loadSound, persist } from './store.js';
import { startOf, problems } from '../rows.js';
import { tune } from './sample.js';
import { decode, peaksOf } from './work.js';

const el = $('audio'), cv = $('wave').firstElementChild, ctx = cv.getContext('2d');
let doc = null, url = '', at = 0, playing = false, last = 0, raf = 0, loop = null, flags = [];
const RATES = [1, 0.75, 0.5, 1.25, 1.5];

export const time = () => (url ? el.currentTime : at);
export const isPlaying = () => playing;
export const hasSound = () => !!url;
const len = () => (url && isFinite(el.duration) && el.duration) || (doc ? lengthOf(doc) : 0);

export async function open(d) {
  stop();
  doc = d; at = 0; loop = null;
  if (url) { URL.revokeObjectURL(url); url = ''; el.removeAttribute('src'); el.load(); }
  show();
  if (!d) return;
  const blob = d.sample ? (d.audio = d.audio || await tune(d)) : await loadSound(d);
  if (doc !== d) return;
  if (blob) setBlob(blob);
  show();
}
function setBlob(blob) {
  url = URL.createObjectURL(blob); el.src = url; el.preservesPitch = true; el.playbackRate = prefs.rate;
  if (!doc.peaks) { const d = doc; decode(blob, 16000).then((ab) => { d.peaks = peaksOf(ab.getChannelData(0)); d.length = ab.duration; persist(d); if (doc === d) show(); }).catch(() => {}); }
}
/** Add (or swap) the sound of the open song. */
export async function attach(blob) {
  const d = doc, was = time(); stop();
  if (url) URL.revokeObjectURL(url);
  d.audio = blob; d.hasAudio = true; d.vocals = null; d.peaks = null; persist(d, true);
  setBlob(blob); el.currentTime = was; emit('doc', d); show();
}

export function play() {
  if (!doc || playing) return;
  if (time() >= len() - 0.05) seek(0);
  if (!url && !doc.toldSilent && !document.querySelector('#alert:not([hidden]) [data-do=add]')) { doc.toldSilent = true; say('There’s no sound for this song yet, so the words play in silence.', { act: 'Add the song', do: () => $('audioPick').click() }); }
  playing = true; last = performance.now();
  if (url) el.play().catch((e) => { if (e.name !== 'AbortError') { stop(); say('This browser can’t play that file.'); } });
  $('sheet').classList.add('playing'); show(); cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
}
export function stop() { playing = false; if (url) el.pause(); cancelAnimationFrame(raf); $('sheet').classList.remove('playing'); show(); emit('time', time()); }
export const toggle = () => (playing ? stop() : play());
export function seek(t, o = {}) {
  t = Math.max(0, Math.min(t, len()));
  if (url) el.currentTime = t; else at = t;
  if (!o.keepLoop) loop = null;
  paint(t); emit('time', t);
  if (o.play) play();
}
export function repeat(from, to) { loop = { from: Math.max(0, from - 0.15), to }; seek(loop.from, { keepLoop: true, play: true }); }

function frame(now) {
  if (!playing) return;
  if (!url) { at += (now - last) / 1000 * prefs.rate; } last = now;
  let t = time();
  if (loop && t >= loop.to) { seek(loop.from, { keepLoop: true }); t = loop.from; }
  if (!url && t >= len()) { at = len(); stop(); return; }
  paint(t); emit('time', t);
  raf = requestAnimationFrame(frame);
}
el.addEventListener('ended', stop);
el.addEventListener('pause', () => { if (playing && !el.ended && !el.seeking) stop(); });   // headset or lock screen
el.addEventListener('play', () => { if (!playing) play(); });
el.addEventListener('loadedmetadata', () => { el.playbackRate = prefs.rate; show(); });

/* ---------- the strip ---------- */
let col = {};
function colours() { const s = getComputedStyle(document.documentElement), v = (n) => s.getPropertyValue(n); col = { done: v('--sung'), rest: v('--press'), ink: v('--ink'), bad: v('--bad'), soft: v('--soft') }; }
function paint(t) {
  const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(3, devicePixelRatio || 1);
  if (!w) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  if (!doc) return;
  const L = len() || 1, x = t / L * w, base = h - 9, rows = rowsOf(doc), off = doc.state.offset;
  if (doc.peaks) {
    const gap = 3.5, n = Math.floor(w / gap);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i / n * doc.peaks.length), b = Math.max(a + 1, Math.floor((i + 1) / n * doc.peaks.length)); let m = 0;
      for (let k = a; k < b; k++) m = Math.max(m, doc.peaks[k]);
      const bh = Math.max(2, m / 255 * (base - 3));
      ctx.fillStyle = i * gap < x ? col.done : col.rest;
      ctx.beginPath(); ctx.roundRect(i * gap, (base - bh) / 2 + 1, 2.2, bh, 1.1); ctx.fill();
    }
  } else for (const r of rows) for (const word of r.w) {                                 // no sound: draw the words themselves
    const a = (word.s + off) / L * w, b = Math.max(a + 1.5, (word.e + off) / L * w - .6);
    ctx.fillStyle = b < x ? col.done : col.rest; ctx.beginPath(); ctx.roundRect(a, base * .2, b - a, base * .6, 2); ctx.fill();
  }
  ctx.globalAlpha = .55; ctx.fillStyle = col.soft;
  rows.forEach((r, i) => { if (!flags[i]) ctx.fillRect((startOf(r) + off) / L * w, h - 6, 1, 4); });
  ctx.globalAlpha = 1; ctx.fillStyle = col.bad;
  rows.forEach((r, i) => { if (flags[i]) { ctx.beginPath(); ctx.arc((startOf(r) + off) / L * w, h - 4, 2.4, 0, 7); ctx.fill(); } });
  ctx.fillStyle = col.ink; ctx.beginPath(); ctx.roundRect(Math.max(0, Math.min(w - 2, x - 1)), 0, 2, base + 2, 1); ctx.fill();
  const sec = Math.floor(t);
  if (paint.sec !== sec) { paint.sec = sec; $('now').textContent = clock(t); $('wave').setAttribute('aria-valuenow', sec); $('wave').setAttribute('aria-valuetext', `${clock(t)} of ${clock(L)}`); }
}
export function show() {
  $('dock').hidden = !doc;
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('playShape').setAttribute('d', playing ? 'M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z' : 'M7 4.5v15l12.5-7.5z');
  if (!doc) return;
  flags = []; problems(rowsOf(doc)).forEach((p) => { flags[p.i] = true; });
  $('len').textContent = clock(len()); $('wave').setAttribute('aria-valuemax', Math.round(len()));
  $('addAudio').hidden = !!url || !!doc.hasAudio; $('speed').textContent = prefs.rate + '×';
  paint.sec = -1; paint(time());
}

export function initPlayer() {
  colours();
  $('play').onclick = toggle;
  $('speed').onclick = () => { const r = RATES[(RATES.indexOf(prefs.rate) + 1) % RATES.length]; setPref('rate', r); el.playbackRate = r; show(); };
  const wave = $('wave'), to = (e) => { const b = wave.getBoundingClientRect(); seek((e.clientX - b.left) / b.width * len()); };
  wave.onpointerdown = (e) => { wave.setPointerCapture(e.pointerId); to(e); wave.onpointermove = to; };
  wave.onpointerup = wave.onpointercancel = () => { wave.onpointermove = null; };
  wave.onkeydown = (e) => { const d = { ArrowLeft: -2, ArrowRight: 2, PageUp: -15, PageDown: 15 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); seek(time() + d); } else if (e.key === 'Home') seek(0); };
  $('addAudio').onclick = () => $('audioPick').click();
  new ResizeObserver(() => paint(time())).observe(wave);
  on('look', () => { colours(); paint(time()); });
  on('doc', (d) => { if (d === doc) show(); });
  if ('mediaSession' in navigator) {
    for (const [k, f] of [['play', play], ['pause', stop], ['seekbackward', () => seek(time() - 5)], ['seekforward', () => seek(time() + 5)]]) try { navigator.mediaSession.setActionHandler(k, f); } catch { /* not here */ }
    on('open', (d) => { if (d) navigator.mediaSession.metadata = new MediaMetadata({ title: d.title, artist: d.artist }); });
  }
}
