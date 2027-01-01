/* Everything the user can make their own. Kept in this browser. */
import { $, emit, segment, openDialog, esc, app } from './base.js';
import { setCensorWords } from '../core.js';

const KEY = 'wlf.prefs';
export const DEFAULTS = {
  theme: 'auto', palette: 'marigold', hue: 85, face: 'poster', size: 1, lineGap: 1, sit: 'left', fx: 'fill', follow: true,
  gentle: false, autoOpen: true, rate: 1,
  pieces: 'auto', pieceMb: 1, overflowed: false,           // small pieces: on for phones, and wherever a song once ran out of memory
  model: 'auto', lang: 'en',
  format: 'words', lrcExt: 'txt', fileName: '{title}', precision: 2, tags: false,
  gap: 0.5, maxChars: 60, capitalBreak: true, capitalize: true, trimPunct: true, censor: false, censorStyle: 'partial', censorAlso: '', censorNever: '',
  speeds: {}, knowsPaste: false, knowsSheet: false,
};
const LOOK = ['theme', 'palette', 'hue', 'face', 'size', 'lineGap', 'sit', 'fx', 'follow'];

function load() {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const mine = read(KEY);
  if (mine) return { ...DEFAULTS, ...mine };
  // Settings from version 2.
  const old = read('srt-lyric-converter.v1.rules') || {}, p = { ...DEFAULTS };
  for (const k of ['gap', 'maxChars', 'capitalBreak', 'capitalize', 'trimPunct', 'censor', 'censorStyle', 'precision']) if (old[k] !== undefined) p[k] = old[k];
  if (old.wordTimes === false) p.format = 'lines';
  const m = read('srt-lyric-converter.v1.model'), l = read('srt-lyric-converter.v1.lang');
  if (m) p.model = m;
  if (l) p.lang = l;
  return p;
}
export const prefs = load();
const words = (s) => String(s).split(/[,\n]+/).map((w) => w.trim()).filter(Boolean);
const applyCensor = () => setCensorWords(words(prefs.censorAlso), words(prefs.censorNever));
applyCensor();

export function setPref(k, v) {
  if (prefs[k] === v) return;
  prefs[k] = v;
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private window: lasts until it closes */ }
  if (k === 'censorAlso' || k === 'censorNever') applyCensor();
  if (LOOK.includes(k)) applyLook();
  emit('pref', k);
}

/* ---------- look ---------- */
export const PALETTES = {
  marigold: { name: 'Marigold', ah: 85, sh: 52, ac: .155, nh: 305 },
  ember: { name: 'Ember', ah: 42, ac: .155, nh: 345 },
  rose: { name: 'Rose', ah: 5, ac: .135, nh: 265 },
  orchid: { name: 'Orchid', ah: 318, ac: .14, nh: 285 },
  iris: { name: 'Iris', ah: 285, ac: .125, nh: 270 },
  lagoon: { name: 'Lagoon', ah: 205, ac: .12, nh: 240 },
  fern: { name: 'Fern', ah: 148, ac: .155, nh: 175 },
  paper: { name: 'Plain', ah: 95, ac: .012, nh: 90, nc: .004 },
};
const FACES = {
  poster: ['Poster', "'Bricolage Grotesque', 'Segoe UI', system-ui, sans-serif"],
  clean: ['Clean', "'Instrument Sans', 'Segoe UI', system-ui, sans-serif"],
  book: ['Book', "'Newsreader', Georgia, 'DejaVu Serif', serif"],
  typed: ['Typed', "'JetBrains Mono', ui-monospace, 'DejaVu Sans Mono', monospace"],
  device: ['Device', 'system-ui, -apple-system, sans-serif'],
};
const darkNow = matchMedia('(prefers-color-scheme: dark)');
darkNow.addEventListener('change', applyLook);

export function applyLook() {
  const r = document.documentElement, p = prefs.palette === 'own' ? { ah: prefs.hue, sh: prefs.hue > 65 && prefs.hue < 125 ? 52 + (prefs.hue - 65) : prefs.hue, ac: .14, nh: (prefs.hue + 215) % 360 } : PALETTES[prefs.palette] || PALETTES.marigold;
  r.toggleAttribute('data-dark', prefs.theme === 'dark' || (prefs.theme === 'auto' && darkNow.matches));
  r.style.setProperty('--ah', p.ah); r.style.setProperty('--sh', p.sh ?? p.ah); r.style.setProperty('--ac', p.ac); r.style.setProperty('--nh', p.nh); r.style.setProperty('--nc', p.nc ?? .034);
  r.style.setProperty('--lyric', prefs.size); r.style.setProperty('--gap', prefs.lineGap);
  r.style.setProperty('--lyricface', (FACES[prefs.face] || FACES.poster)[1]);
  for (const f of ['fill', 'pop', 'line']) r.classList.toggle('fx-' + f, prefs.fx === f);
  r.classList.toggle('centred', prefs.sit === 'centre');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && document.body) requestAnimationFrame(() => { meta.content = rgb(getComputedStyle(document.body).backgroundColor); if (app) app.colours(meta.content, r.hasAttribute('data-dark')); emit('look'); });
}
/** Any CSS colour → #rrggbb (browser bars and the Android app don't read oklch). */
export function rgb(css) {
  const c = document.createElement('canvas'); c.width = c.height = 1;
  const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = css; x.fillRect(0, 0, 1, 1);
  return '#' + [...x.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function initLook(piecesOn) {
  $('openLook').onclick = () => { show(); openDialog('dLook'); };
  $('palettes').innerHTML = Object.entries(PALETTES).map(([k, p]) => `<button class="swatch" data-v="${k}" title="${p.name}" aria-label="${p.name}" style="--a:oklch(.83 ${p.ac} ${p.ah});--b:oklch(.3 ${(p.nc ?? .034) * 2.4} ${p.nh})"></button>`).join('');
  $('faces').innerHTML = Object.entries(FACES).map(([k, f]) => `<button data-v="${k}"><b style="font-family:${esc(f[1])}">Aa</b>${f[0]}</button>`).join('');
  const showTheme = segment($('theme'), 'v', (v) => { setPref('theme', v); show(); });
  const showPal = segment($('palettes'), 'v', (v) => { setPref('palette', v); show(); });
  const showFace = segment($('faces'), 'v', (v) => { setPref('face', v); show(); });
  const showSit = segment($('sit'), 'v', (v) => { setPref('sit', v); show(); });
  const showFx = segment($('fx'), 'v', (v) => { setPref('fx', v); show(); });
  $('hue').oninput = (e) => { prefs.palette = 'own'; setPref('hue', +e.target.value); applyLook(); show(); };
  $('size').oninput = (e) => { setPref('size', +e.target.value); show(); };
  $('lineGap').oninput = (e) => { setPref('lineGap', +e.target.value); show(); };
  $('pieces').onchange = (e) => { setPref('pieces', e.target.checked ? 'on' : 'off'); show(); };
  $('pieceMb').oninput = (e) => { setPref('pieceMb', +e.target.value); show(); };
  for (const k of ['follow', 'gentle', 'autoOpen']) $(k).onchange = (e) => setPref(k, e.target.checked);
  $('resetLook').onclick = () => { for (const k of LOOK) setPref(k, DEFAULTS[k]); show(); };
  const pv = ['The harbour lights are humming low', 'And every boat is drifting home'];
  $('lookPreview').innerHTML = pv.map((l, i) => `<p class="${i ? '' : 'now'}">${l.split(' ').map((w, n) => `<span class="w${n < 3 ? ' sung' : n === 3 ? ' sung on' : ''}" style="--p:${n < 3 ? 100 : n === 3 ? 55 : 0}">${w}</span>`).join(' ')}</p>`).join('');
  function show() {
    showTheme(prefs.theme); showPal(prefs.palette); showFace(prefs.face); showFx(prefs.fx); showSit(prefs.sit);
    $('hue').value = prefs.hue; $('size').value = prefs.size; $('lineGap').value = prefs.lineGap;
    $('sizeOut').textContent = Math.round(prefs.size * 100) + '%'; $('gapLnOut').textContent = Math.round(prefs.lineGap * 100) + '%';
    for (const k of ['follow', 'gentle', 'autoOpen']) $(k).checked = prefs[k];
    $('pieces').checked = piecesOn(); $('pieceBox').hidden = !piecesOn(); $('pieceMb').value = prefs.pieceMb;
    const sec = prefs.pieceMb * 1048576 / 16200;                                 // a YouTube song is about 130 kbit/s
    $('pieceOut').textContent = `${prefs.pieceMb} MB, about ${sec < 100 ? Math.round(sec / 5) * 5 + ' seconds' : (sec / 60).toFixed(1).replace('.0', '') + ' minutes'} of a song`;
  }
}
