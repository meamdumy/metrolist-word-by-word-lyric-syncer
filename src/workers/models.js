/* Model files on the user's own disk: the browser's private file system (OPFS), shared by both workers.
 * Downloads stream straight to disk and pick up where they stopped after a dropped connection.
 * "<name>.ok" is written only once a file is complete. */
export const fileName = (url) => String((url && url.url) || url).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180);

/** Some browsers never answer about storage (private windows, mostly). Carry on without it after a few seconds. */
const soon = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
export const openDir = () => soon((async () => {
  try { return await (await navigator.storage.getDirectory()).getDirectoryHandle('models', { create: true }); } catch { return null; }
})(), 4000);
export const modelDir = openDir();

export async function stored(url) {
  const dir = await modelDir;
  if (!dir) return null;
  try { await dir.getFileHandle(fileName(url) + '.ok'); return await (await dir.getFileHandle(fileName(url))).getFile(); } catch { return null; }
}
export async function forget(url) {
  const dir = await modelDir;
  for (const n of [fileName(url) + '.ok', fileName(url)]) { try { await dir.removeEntry(n); } catch { /* wasn't there */ } }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Fatal extends Error {}

async function writer(handle) {
  if (handle.createSyncAccessHandle) {             // every current browser; also keeps what arrived before a drop
    const h = await handle.createSyncAccessHandle();
    return { at: h.getSize(), reset: () => h.truncate(0), write: (b, at) => { h.write(b, { at }); }, close: () => { h.flush(); h.close(); } };
  }
  const w = await handle.createWritable();
  return { at: 0, reset: () => {}, write: (b) => w.write(b), close: () => w.close() };
}

/** Get a model file, from disk if it's there. Returns a File, or a Blob when this browser can't store it. */
export async function getModel(url, onBytes = () => {}) {
  const have = await stored(url);
  if (have) return have;
  const dir = await modelDir, name = fileName(url);
  let out = null, got = 0, parts = null;
  try { if (dir) { out = await writer(await dir.getFileHandle(name, { create: true })); got = out.at; } } catch { out = null; }
  if (!out) parts = [];
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, got ? { headers: { Range: `bytes=${got}-` } } : {});
      if (res.status === 416 && got) { onBytes(got, got); break; }         // everything had already arrived
      if (!res.ok || !res.body) throw new (res.status < 500 && res.status !== 429 ? Fatal : Error)(`The model couldn’t be downloaded (error ${res.status}).`);
      if (res.status !== 206 && got) { got = 0; if (out) out.reset(); else parts = []; }
      const total = got + (+res.headers.get('content-length') || 0), reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (out) {
          try { await out.write(value, got); }
          catch (e) { throw new Fatal(/quota|space/i.test(String(e)) ? 'There isn’t enough free space for this model. Free some space or pick a smaller one.' : 'The model couldn’t be saved on this device.'); }
        } else parts.push(value);
        got += value.length; onBytes(got, total);
      }
      if (total && got < total) throw new Error('The connection dropped.');
      break;
    } catch (e) {
      if (e instanceof Fatal || attempt >= 4) {
        if (out) { try { await out.close(); } catch { /* ignore */ } }
        throw new Error(e instanceof Fatal ? e.message : 'The download stopped. Check your connection and start again: it carries on from where it stopped.');
      }
      await sleep(1000 * 2 ** attempt);
    }
  }
  if (!out) return new Blob(parts);
  await out.close();
  await dir.getFileHandle(name + '.ok', { create: true });
  return await (await dir.getFileHandle(name)).getFile();
}

/** Several files, one progress bar. */
export async function getModels(urls, post) {
  const todo = [];
  for (const u of urls) if (!(await stored(u))) todo.push(u);
  const got = {}, size = {};
  let last = 0;
  await Promise.all(todo.map((u) => getModel(u, (g, t) => {
    got[u] = g; size[u] = t;
    const now = performance.now();
    if (now - last < 120 && g < t) return;
    last = now;
    if (Object.keys(size).length < todo.length) return;
    post({ type: 'download', loaded: todo.reduce((n, x) => n + got[x], 0), total: todo.reduce((n, x) => n + size[x], 0) });
  })));
}

/** Threads for the processor path: all but one core, or half of them when asked to go easy. */
export function threads(gentle) {
  if (!self.crossOriginIsolated) return 1;
  const cores = navigator.hardwareConcurrency || 4;
  return gentle ? Math.max(1, Math.min(4, cores >> 1)) : Math.max(1, Math.min(8, cores - 1));
}
/** "Go easy": rest as long as the last piece of work took, so the device stays cool and usable. */
export const rest = (gentle, ms) => (gentle ? sleep(Math.min(2000, ms)) : null);
