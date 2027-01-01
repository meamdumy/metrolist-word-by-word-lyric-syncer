/* The lyric sheet: shows the lines, colours them as they're sung, and is where every edit happens. */
import * as R from '../rows.js';
import { $, esc, icon, fine, parseClock, on, say, narrow, calm, touch, plural, hush } from './base.js';
import { prefs } from './prefs.js';
import { rowsOf, edit, commit, undo } from './store.js';
import * as P from './player.js';

const list = $('sheet'), pop = $('pop');
let doc = null, els = new Map(), starts = [], now = -1, nowWord = -1, sel = null, follow = 0, tap = null, flags = new Map();
const WHY = { guess: ['Guessed', 'None of this line was heard, so its time is a guess.'], unsure: ['Unsure', 'Most of this line wasn’t heard. Check its time.'], order: ['Out of order', 'This line starts before the one above it.'] };

export const current = () => doc;
export function openSheet(d) { doc = d; els = new Map(); list.textContent = ''; now = nowWord = -1; sel = null; closePop(); endTap(); if (d) render(); }

const STYLE = ['capitalize', 'trimPunct', 'censor', 'censorStyle', 'censorAlso', 'censorNever'];
/** Only lines that changed are rebuilt. */
export function render() {
  if (!doc) return;
  const rows = rowsOf(doc), off = doc.state.offset, style = STYLE.map((k) => prefs[k]).join('|') + off, keep = new Map();
  flags = new Map(R.problems(rows).map((p) => [p.i, p.why]));
  let prev = null, before = null;
  rows.forEach((r, i) => {
    let li = els.get(r.id);
    const flag = flags.get(i) || '', rest = prev && R.startOf(r) - R.endOf(prev) > 4;
    if (!li || li._r !== r || li._s !== style || li._f !== flag) {
      const was = li; li = line(r, flag, off); li._r = r; li._s = style; li._f = flag;
      if (was && was.isConnected) was.replaceWith(li);
    }
    li.classList.toggle('rest', !!rest); li.dataset.i = i;
    if (li.previousElementSibling !== before || !li.isConnected) { if (before) before.after(li); else list.prepend(li); }
    keep.set(r.id, li); prev = r; before = li;
  });
  els.forEach((li, id) => { if (!keep.has(id)) li.remove(); });
  els = keep; starts = rows.map((r) => R.startOf(r) + off); now = nowWord = -1;
  if (!rows.length) list.innerHTML = '<li class="note" style="padding:24px 8px;font:400 17px/1.5 var(--body)">No lines left. Press Undo to bring them back.</li>';
  select(); paint(P.time());
}
function line(r, flag, off) {
  const li = document.createElement('li'), t = R.displayWords(r.w, prefs), at = fine(R.startOf(r) + off);
  li.className = 'ln' + (flag ? ' check' : '');
  li.innerHTML = `<button class="at" aria-label="Play from ${at}" title="Play from here">${at}</button><p${/[\u0590-\u08ff\ufb1d-\ufefc]/.test(R.plainText(r)) ? ' dir="rtl"' : ''}>` +
    r.w.map((w, k) => `<button class="w" data-k="${k}" tabindex="${k ? -1 : 0}">${esc(t[k] || w.t)}</button>`).join(' ') +
    (flag ? ` <span class="flag" title="${WHY[flag][1]}">${WHY[flag][0]}</span>` : '') +
    `</p><button class="icon more" aria-label="Edit line: ${esc(t.join(' '))}" title="Edit this line">${icon('more')}</button>`;
  return li;
}

/* ---------- colouring as it plays ---------- */
function paint(t) {
  if (!doc || list.hidden) return;
  let i = -1; for (let k = 0, best = -1; k < starts.length; k++) if (starts[k] <= t + 0.02 && starts[k] >= best) { best = starts[k]; i = k; }
  const rows = rowsOf(doc), kids = list.children;
  if (i !== now) {
    for (let k = 0; k < kids.length; k++) { kids[k].classList.toggle('now', k === i); kids[k].classList.toggle('past', k < i); }
    now = i; nowWord = -1;
    if (i >= 0 && kids[i] && P.isPlaying() && prefs.follow && performance.now() > follow && !sel) kids[i].scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
    if (i >= 0 && rows[i]) for (const b of kids[i].querySelectorAll('.w')) { b.style.setProperty('--p', 0); b.classList.remove('sung', 'on'); }
  }
  if (i < 0 || !rows[i]) return;
  const w = rows[i].w, off = doc.state.offset; let k = -1; while (k + 1 < w.length && w[k + 1].s + off <= t + 0.005) k++;
  const bs = kids[i].getElementsByClassName('w');
  if (k !== nowWord) { for (let n = 0; n < bs.length; n++) { bs[n].style.setProperty('--p', n < k ? 100 : 0); bs[n].classList.toggle('sung', n <= k); bs[n].classList.toggle('on', n === k); } nowWord = k; }
  if (k >= 0 && bs[k]) { const s = w[k].s + off, e = Math.max(s + .08, Math.min(w[k].e + off, w[k + 1] ? w[k + 1].s + off : Infinity)); bs[k].style.setProperty('--p', Math.max(0, Math.min(100, (t - s) / (e - s) * 100)).toFixed(1)); }
}
on('time', paint);
for (const e of ['wheel', 'touchmove']) addEventListener(e, () => { follow = performance.now() + 4000; }, { passive: true });   // let people look around

/* ---------- picking ---------- */
function select() { list.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel')); if (!sel) return; const i = rowsOf(doc).findIndex((r) => r.id === sel.id), li = list.children[i]; if (i < 0) { closePop(); return; } li.classList.add('sel'); if (sel.k != null && li.querySelectorAll('.w')[sel.k]) li.querySelectorAll('.w')[sel.k].classList.add('sel'); }
const here = () => rowsOf(doc).findIndex((r) => r.id === sel.id);
const change = (rows, o) => edit(doc, rows, o);

list.addEventListener('click', (e) => {
  const li = e.target.closest('.ln'), b = e.target.closest('button'); if (!li || !b || !doc) return;
  const i = +li.dataset.i, r = rowsOf(doc)[i];
  if (b.classList.contains('at')) { closePop(); P.seek(starts[i], { play: true }); return; }
  if (b.classList.contains('more')) menuLine(r.id, b); else menuWord(r.id, +b.dataset.k, b);
});
list.addEventListener('keydown', (e) => {
  const b = e.target.closest('.w, .at, .more'), li = b && b.closest('.ln'); if (!li) return;
  const go = (to) => { if (to) { e.preventDefault(); e.stopPropagation(); to.focus(); } };
  const all = [...li.querySelectorAll('.at, .w, .more')], n = all.indexOf(b);
  if (e.key === 'ArrowRight') go(all[n + 1]); else if (e.key === 'ArrowLeft') go(all[n - 1]);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const o = e.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling; if (o) { const q = [...o.querySelectorAll('.at, .w, .more')]; go(b.classList.contains('more') ? q[q.length - 1] : q[Math.min(n, q.length - 2)]); } }
});

/* ---------- the two small menus ---------- */
let back = null, onClose = null;
export function closePop() {
  if (pop.hidden) return;
  const f = onClose; onClose = null; if (f) f();
  pop.hidden = true; pop.textContent = ''; list.style.paddingBottom = ''; const s = sel; sel = null; select(); $('scrim').style.display = '';
  if (back && s && doc) { const i = rowsOf(doc).findIndex((r) => r.id === s.id), li = list.children[i]; if (li && !touch) (li.querySelector(s.k != null ? `.w[data-k="${s.k}"]` : '.more') || li.querySelector('.w')).focus({ preventScroll: true }); }
  back = null;
}
function openPop(from, html, label) {
  hush(); pop.innerHTML = html; pop.hidden = false; pop.setAttribute('aria-label', label); back = from;
  if (matchMedia('(max-width: 600px)').matches) { const r = from.closest('.ln').getBoundingClientRect(), room = innerHeight - pop.offsetHeight - 14; list.style.paddingBottom = pop.offsetHeight + 'px'; if (r.bottom > room) scrollBy({ top: r.bottom - room, behavior: calm() ? 'auto' : 'smooth' }); return; }
  const r = from.getBoundingClientRect(), W = pop.offsetWidth, H = pop.offsetHeight;
  const below = r.bottom + 8 + H < innerHeight - 110 || r.top < H + 20;
  pop.style.left = Math.max(12, Math.min(innerWidth - W - 12, list.getBoundingClientRect().right - W, r.left + r.width / 2 - W / 2)) + scrollX + 'px';
  pop.style.top = (below ? r.bottom + 8 : r.top - H - 8) + scrollY + 'px';
  const over = r.bottom + 8 + H - (innerHeight - 110); if (below && over > 0) scrollBy({ top: over, behavior: calm() ? 'auto' : 'smooth' });
}
addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.toast')) { const b = e.target.closest('.w, .more'); closePop(); if (!b && narrow()) { e.preventDefault(); } } }, true);

const stepper = (t) => `<div><span class="lab">Starts at</span><div class="stepper"><button class="icon" data-by="-0.05" aria-label="Earlier by 0.05 seconds">${icon('minus')}</button><input class="field" id="popTime" inputmode="decimal" aria-label="Start time, minutes and seconds" value="${fine(t)}"><button class="icon" data-by="0.05" aria-label="Later by 0.05 seconds">${icon('plus')}</button></div></div>`;
const act = (a, ic, text, cls = '') => `<button data-a="${a}" class="${cls}">${icon(ic)}${text}</button>`;
/** get() → time shown, set(t) → changes it */
function wireTime(get, set) {
  const f = pop.querySelector('#popTime'), put = (t) => { set(Math.max(0, t)); f.value = fine(get()); };
  pop.querySelectorAll('[data-by]').forEach((b) => { b.onclick = () => put(get() + +b.dataset.by); });
  f.onchange = () => { const t = parseClock(f.value); if (isNaN(t)) { say('Write a time like 1:23.45'); f.value = fine(get()); } else put(t); };
  f.onkeydown = (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); put(get() + (e.key === 'ArrowUp' ? .05 : -.05)); } };
  return put;
}

export function menuWord(id, k, from) {
  closePop(); sel = { id, k }; select();
  const r0 = rowsOf(doc)[here()], w0 = r0.w[k], off = () => doc.state.offset, get = () => rowsOf(doc)[here()].w[sel.k].s + off();
  openPop(from, `<div><label class="lab" for="popText">Word</label><input class="field" id="popText" autocapitalize="off" autocomplete="off" spellcheck="false" enterkeyhint="done"></div>${stepper(get())}
    <div class="acts">${act('play', 'play', 'Hear it from this word')}${act('now', 'pin', 'Start it where the song is now')}${k ? act('split', 'split', 'Start a new line here') : ''}${act('cut', 'x', 'Remove this word', 'danger')}</div>`, `Edit “${w0.t}”`);
  const input = pop.querySelector('#popText'); input.value = w0.t;
  if (!touch) { input.focus({ preventScroll: true }); input.select(); }
  const put = wireTime(get, (t) => change(R.setWordStart(rowsOf(doc), here(), sel.k, t - off()), { key: 'time' + id + k }));
  const store = () => { const v = input.value.trim(), i = here(); if (i >= 0 && v && v !== rowsOf(doc)[i].w[k].t) change(R.setWordText(rowsOf(doc), i, k, v)); };
  onClose = store;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!input.value.trim()) pop.querySelector('[data-a=cut]').click(); else closePop(); } };
  pop.onclick = (e) => {
    const a = e.target.closest('[data-a]'); if (!a) return;
    if (a.dataset.a === 'play') { P.seek(get(), { play: true }); return; }
    if (a.dataset.a === 'now') { put(P.time()); return; }
    store(); onClose = null; const i = here(), rows = rowsOf(doc);
    closePop();
    if (a.dataset.a === 'split') change(R.splitRow(rows, i, k));
    else change(R.removeWord(rows, i, k), { say: `Removed “${w0.t}”` });
  };
}

export function menuLine(id, from) {
  closePop(); sel = { id }; select();
  const off = () => doc.state.offset, get = () => R.startOf(rowsOf(doc)[here()]) + off(), i0 = here(), flag = flags.get(i0);
  openPop(from, `${flag ? `<p class="note">${WHY[flag][1]}</p>` : ''}<div><label class="lab" for="popText">Line</label><textarea class="field" id="popText" spellcheck="false" enterkeyhint="done"></textarea></div>${stepper(get())}
    <label class="switch"><span>Move every line after it too</span><input type="checkbox" id="popRest"></label>
    <div class="acts">${act('loop', 'play', 'Hear this line, again and again')}${act('now', 'pin', 'Start it where the song is now')}${flag && flag !== 'order' ? act('ok', 'check', 'It’s right, stop flagging it') : ''}${i0 ? act('join', 'join', 'Join to the line above') : ''}${act('add', 'plus', 'Add a line below')}${act('cut', 'x', 'Remove this line', 'danger')}</div>`, 'Edit line');
  const input = pop.querySelector('#popText'), text0 = R.plainText(rowsOf(doc)[i0]); input.value = text0;
  if (!touch) input.focus({ preventScroll: true });
  const put = wireTime(get, (t) => { const i = here(), rows = rowsOf(doc); change(R.shiftRows(rows, i, t - off() - R.startOf(rows[i]), pop.querySelector('#popRest').checked), { key: 'line' + id }); });
  const store = () => { const v = input.value.replace(/\s+/g, ' ').trim(), i = here(); if (i >= 0 && v && v !== R.plainText(rowsOf(doc)[i])) change(R.setRowText(rowsOf(doc), i, v)); };
  onClose = store;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!input.value.trim()) pop.querySelector('[data-a=cut]').click(); else closePop(); } };
  pop.onclick = (e) => {
    const a = e.target.closest('[data-a]'); if (!a) return; const what = a.dataset.a;
    if (what === 'now') { put(P.time()); return; }
    if (what === 'loop') { const i = here(), r = rowsOf(doc)[i], nx = rowsOf(doc)[i + 1]; P.repeat(get(), Math.max(R.endOf(r), Math.min(nx ? R.startOf(nx) : Infinity, R.endOf(r) + .4)) + off()); return; }
    store(); onClose = null; const i = here(), rows = rowsOf(doc);
    closePop();
    if (what === 'ok') change(R.markOk(rows, i));
    else if (what === 'join') change(R.joinRow(rows, i));
    else if (what === 'cut') change(R.removeRow(rows, i), { say: 'Line removed' });
    else if (what === 'add') {
      const t = P.time() - off(), fits = t > R.startOf(rows[i]) && (!rows[i + 1] || t < R.startOf(rows[i + 1]));
      change(R.addRow(rows, i, 'New line', fits ? t : undefined));
      const li = list.children[i + 1]; menuLine(rowsOf(doc)[i + 1].id, li.querySelector('.more')); const ta = pop.querySelector('#popText'); ta.focus(); ta.select();
    }
  };
}
/** Step through the lines worth checking. */
export function nextProblem() {
  const ps = R.problems(rowsOf(doc)); if (!ps.length) return;
  const p = ps.find((x) => x.i > now) || ps[0], li = list.children[p.i];
  li.scrollIntoView({ block: 'center', behavior: 'auto' }); P.seek(Math.max(0, starts[p.i] - 1.5)); now = p.i;
  menuLine(rowsOf(doc)[p.i].id, li.querySelector('.more'));
}

/* ---------- tapping times in ---------- */
export function startTap() {
  closePop(); const rows = rowsOf(doc); if (!rows.length) return;
  const i = Math.max(0, now); tap = { mode: 'line', i: P.time() > starts[0] ? i : 0, k: 0 };
  $('tapper').hidden = false; $('dock').classList.add('tapping'); doc.lastKey = null; showTap();
  P.seek(Math.max(0, starts[tap.i] - 3), { play: true });
}
export const tapping = () => !!tap;
export function endTap() {
  if (!tap) return; const was = tap; tap = null; $('tapper').hidden = true; $('dock').classList.remove('tapping'); P.stop();
  if (doc && was.did) { commit(doc, { [doc.state.on === 'lyrics' && doc.state.lyrics ? 'lyrics' : 'heard']: R.fitBetween(rowsOf(doc)) }, { key: 'tap' }); doc.lastKey = null; say(`${plural(was.did, 'time')} tapped in`, { act: 'Undo', do: () => undo(doc) }); }
}
export function setTapMode(m) { if (tap) { tap.mode = m; tap.k = 0; showTap(); } }
function showTap() {
  const r = rowsOf(doc)[tap.i];
  $('tap').textContent = r ? (tap.mode === 'line' ? 'Tap: ' + R.displayWords(r.w, prefs).join(' ') : `Tap: ${R.displayWords(r.w, prefs)[tap.k]}`) : 'All done';
  $('tapMode').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === tap.mode)));
  const li = list.children[tap.i]; if (li) li.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
}
export function doTap() {
  if (!tap) return; if (!P.isPlaying()) { P.play(); return; }
  const rows = rowsOf(doc); if (!rows[tap.i]) { endTap(); return; }
  const t = Math.max(0, P.time() - doc.state.offset - 0.04 * prefs.rate);                       // fingers lag a little
  let next = rows;
  if (tap.mode === 'line') next = R.setRowStart(rows, tap.i, t);
  else next = rows.map((r, i) => (i !== tap.i ? r : { ...r, hand: true, ok: true, w: r.w.map((w, k) => (k < tap.k ? (k === tap.k - 1 ? { ...w, e: t } : w) : { ...w, s: t + (k - tap.k) * .2, e: t + (k - tap.k) * .2 + .2, x: true })) }));
  change(next, { key: 'tap' }); tap.did = (tap.did || 0) + 1;
  if (tap.mode === 'word' && tap.k + 1 < rows[tap.i].w.length) tap.k++; else { tap.i++; tap.k = 0; }
  if (tap.i >= rows.length) endTap(); else showTap();
}
on('doc', (d) => { if (d === doc) render(); });
on('pref', (k) => { if (STYLE.includes(k)) render(); });
