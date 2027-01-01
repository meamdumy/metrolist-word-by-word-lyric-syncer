/* Small shared pieces: elements, messages, dialogs, times, events. */
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const icon = (n) => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const touch = matchMedia('(hover: none)').matches;
export const narrow = () => matchMedia('(max-width: 1020px)').matches;
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
if (touch) document.documentElement.classList.add('touch');

export const clock = (t) => { t = Math.max(0, t || 0); return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };
export const fine = (t) => { const c = Math.round(Math.max(0, t) * 100); return `${Math.floor(c / 6000)}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
/** "1:23.45", "83.45" or "1:23,45" → seconds, NaN when it isn't a time. */
export function parseClock(v) {
  const m = /^\[?(?:(\d+):)?(\d+(?:[.,]\d+)?)\]?$/.exec(String(v).trim());
  return m ? (m[1] ? +m[1] * 60 : 0) + parseFloat(m[2].replace(',', '.')) : NaN;
}
export const size = (mb) => (mb >= 1000 ? (mb / 1000).toFixed(1) + ' GB' : Math.round(mb) + ' MB');

const listeners = {};
export const on = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };
export const emit = (name, data) => (listeners[name] || []).forEach((fn) => fn(data));

let toastEl = null, toastTimer = 0;
/** say('Line removed', { act: 'Undo', do: undo }) */
export function say(msg, opts = {}) {
  clearTimeout(toastTimer);
  if (toastEl) toastEl.remove();
  toastEl = document.createElement('div');
  toastEl.className = 'toast';
  const p = document.createElement('p'); p.textContent = msg; toastEl.append(p);
  if (opts.act || opts.stay) {
    const b = document.createElement('button'); b.textContent = opts.act || 'OK';
    b.onclick = () => { toastEl.remove(); if (opts.do) opts.do(); };
    toastEl.append(b);
  }
  // Inside an open dialog, so it isn't hidden behind it.
  (document.querySelector('dialog[open]') || $('toasts')).append(toastEl);
  const el = toastEl;
  if (!opts.stay) toastTimer = setTimeout(() => el.remove(), opts.act ? 7000 : 3200);
}

export const hush = () => { if (toastEl) toastEl.remove(); };

export function openDialog(id) { const d = $(id); if (!d.open) { d.showModal(); const h = d.querySelector('h2'); h.tabIndex = -1; h.focus({ preventScroll: true }); } return d; }
export function closeDialogs() { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); }
document.addEventListener('click', (e) => {
  const d = e.target.closest('dialog');
  if (e.target.closest('[data-close]')) d.close();
  else if (e.target.tagName === 'DIALOG') {                          // a press on the backdrop
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close();
  }
});

/** One-of-many buttons: group(el, 'v', value => …). Returns a function that shows the current one. */
export function segment(el, key, pick) {
  el.addEventListener('click', (e) => { const b = e.target.closest(`[data-${key}]`); if (b) pick(b.dataset[key]); });
  return (v) => el.querySelectorAll(`[data-${key}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[key] === String(v))));
}

export async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
    (document.querySelector('dialog[open]') || document.body).append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    if (!ok) { say('Copying is blocked here. Use Save instead.'); return false; }
  }
  if (msg) say(msg);
  return true;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) copyText(b.dataset.copy, 'Command copied');
});

/** The Android app talks to the page through this; null in a browser. */
export const app = window.wlfApp || null;
