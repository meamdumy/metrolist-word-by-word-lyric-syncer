/* Offline use, and the two headers that let the processor path use every core (GitHub Pages can't send them).
 * Models aren't here: they live in the browser's private file system. */
const VERSION = '/*VERSION*/', SHELL = 'shell-' + VERSION, CDN = 'cdn';
const FILES = ['./', 'whisper-worker.js', 'separator-worker.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/192.png', 'fonts/bricolage.woff2', 'fonts/instrument.woff2', 'fonts/jetbrains-mono.woff2', 'helper/youtube_audio_helper.py'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('shell-') && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
const late = (ms) => new Promise((r, no) => setTimeout(() => no(new Error('slow')), ms));
async function page(req) {                                  // newest version when there's a connection, the saved one when there isn't
  const c = await caches.open(SHELL);
  try { const res = await Promise.race([fetch(req), late(4000)]); if (res.ok && new URL(req.url).search === '') c.put('./', res.clone()); return isolate(res); }
  catch { return isolate(await c.match('./')) || Response.error(); }
}
async function saved(req, name) {
  const c = await caches.open(name), hit = await c.match(req, { ignoreSearch: name === SHELL });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type !== 'opaque') c.put(req, res.clone());
  return res;
}
async function shared(req) {                                // files shared from another app on a phone
  const form = await req.formData(), files = form.getAll('files').filter((f) => f && f.name), c = await caches.open('shared');
  await Promise.all(files.map((f, i) => c.put(`shared-${i}`, new Response(f, { headers: { 'content-type': f.type, 'x-name': encodeURIComponent(f.name) } }))));
  const q = new URLSearchParams(files.length ? { shared: 'files' } : {});
  for (const k of ['title', 'text', 'url']) if (!files.length && form.get(k)) q.set(k, form.get(k));
  return Response.redirect('./?' + q, 303);
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url), mine = u.origin === location.origin;
  if (mine && e.request.method === 'POST' && u.pathname.endsWith('/share')) { e.respondWith(shared(e.request)); return; }
  if (e.request.method !== 'GET') return;
  if (mine && e.request.mode === 'navigate') e.respondWith(page(e.request));
  else if (mine) e.respondWith(saved(e.request, SHELL).then(isolate));
  else if (u.hostname === 'cdn.jsdelivr.net') e.respondWith(saved(e.request, CDN));
});
