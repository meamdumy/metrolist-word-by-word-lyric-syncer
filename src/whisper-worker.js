/* Whisper Lyric Fetcher — Whisper speech-to-text worker (runs in the browser, nothing is uploaded).
 * Messages in:  {type:'run', model, device, audio: Float32Array (16 kHz mono), language}
 * Messages out: {type:'status', stage, text}
 *               {type:'download', file, loaded, total}
 *               {type:'window', index, count, words:[{text,start,end}]}
 *               {type:'done', words, seconds}
 *               {type:'error', message}
 */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;

const SR = 16000;
let WINDOW = 30;     // seconds Whisper sees at once
let STEP = 25;       // windows overlap; each keeps the words in its middle
let asr = null, asrKey = '';

function post(msg) { self.postMessage(msg); }

const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', q4f16: '_q4f16' };

/* Model storage. Browsers' Cache Storage refuses single files this big ("Unexpected internal
 * error" at ~370 MB), so models are kept in the origin-private file system (OPFS) instead,
 * which streams to disk. transformers.js reads them through its custom-cache hook. */
const modelDir = (async () => {
  try { const root = await navigator.storage.getDirectory(); return await root.getDirectoryHandle('models', { create: true }); }
  catch (e) { return null; }
})();
const fileName = (req) => String((req && req.url) || req).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180);
const opfsCache = {
  async match(req) {
    const dir = await modelDir; if (!dir) return undefined;
    const name = fileName(req);
    try {
      await dir.getFileHandle(name + '.ok');               // written only after a complete download
      const file = await (await dir.getFileHandle(name)).getFile();
      return new Response(file, { headers: { 'content-length': String(file.size) } });
    } catch (e) { return undefined; }
  },
  async put(req, res) {
    const dir = await modelDir; if (!dir || !res.body) return;
    const name = fileName(req);
    try {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await res.body.pipeTo(w);
      await dir.getFileHandle(name + '.ok', { create: true });
    } catch (e) {
      try { await dir.removeEntry(name); } catch (e2) { /* ignore */ }
    }
  },
};
const storageReady = modelDir.then((dir) => {
  if (dir) { env.useBrowserCache = false; env.useCustomCache = true; env.customCache = opfsCache; }
  return !!dir;
});

// Download the two big model files ourselves, with progress, streaming them straight to disk.
async function prefetch(model, dtype) {
  if (!(await storageReady)) return;
  const base = `https://huggingface.co/${model}/resolve/main/onnx/`;
  const urls = [`${base}encoder_model${SUFFIX[dtype.encoder_model]}.onnx`, `${base}decoder_model_merged${SUFFIX[dtype.decoder_model_merged]}.onnx`];
  const todo = [];
  for (const u of urls) if (!(await opfsCache.match(u))) todo.push(u);
  if (!todo.length) return;
  const cache = opfsCache;
  const sizes = {}, got = {};
  const report = () => {
    let L = 0, T = 0; for (const u of todo) { L += got[u] || 0; T += sizes[u] || 0; }
    post({ type: 'download', file: 'model', loaded: L, total: T });
  };
  await Promise.all(todo.map(async (u) => {
    const res = await fetch(u);
    if (!res.ok || !res.body) throw new Error(`Couldn’t download the model (${res.status}). Check your connection and try again.`);
    sizes[u] = +res.headers.get('content-length') || 0;
    const [forCache, forCount] = res.body.tee();
    const counting = (async () => {
      const r = forCount.getReader();
      for (;;) { const { done, value } = await r.read(); if (done) break; got[u] = (got[u] || 0) + value.length; report(); }
    })();
    try { await Promise.all([cache.put(u, new Response(forCache)), counting]); }
    catch (e) { await counting.catch(() => {}); }   // full disk etc.: transformers.js will fetch it itself
  }));
}

async function load(model, device, dtype) {
  const key = model + '|' + device + '|' + JSON.stringify(dtype);
  if (asr && asrKey === key) return asr;
  if (asr && asr.dispose) { try { await asr.dispose(); } catch (e) { /* ignore */ } }
  asr = null;
  post({ type: 'status', stage: 'download', text: 'Getting the speech model' });
  await storageReady;
  await prefetch(model, dtype);
  post({ type: 'status', stage: 'model', text: 'Loading the speech model' });
  asr = await pipeline('automatic-speech-recognition', model, { device, dtype });
  asrKey = key;
  return asr;
}

function rms(a, from, to) {
  let s = 0, n = 0;
  for (let i = from; i < to; i += 4) { s += a[i] * a[i]; n++; }
  return n ? Math.sqrt(s / n) : 0;
}

// Whisper invents text over silence and music ("Thank you.", the same line again and again).
function dropHallucinations(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    let j = i;
    while (j < words.length && words[j].end - words[j].start < 0.025) j++;
    if (j - i >= 4) { i = j - 1; continue; }        // 4+ zero-length words in a row
    out.push(words[i]);
  }
  return out;
}

async function run({ model, device, dtype, audio, language, win, step, debug }) {
  const t0 = performance.now();
  WINDOW = win || 30; STEP = step || 25;
  const transcriber = await load(model, device, dtype);
  const total = audio.length / SR;
  const count = Math.max(1, Math.ceil(Math.max(0, total - (WINDOW - STEP)) / STEP));
  const all = [];
  post({ type: 'status', stage: 'transcribe', text: 'Listening' });
  for (let k = 0; k < count; k++) {
    const ws = k * STEP, we = Math.min(total, ws + WINDOW);
    const from = Math.floor(ws * SR), to = Math.floor(we * SR);
    const keepFrom = k === 0 ? 0 : ws + (WINDOW - STEP) / 2;
    const keepTo = k === count - 1 ? Infinity : ws + WINDOW - (WINDOW - STEP) / 2;
    let words = [], heard = '';
    if (rms(audio, from, to) > 0.004) {            // skip silent stretches
      // English-only models (".en") refuse task/language options; multilingual ones need task set.
      const opts = { return_timestamps: 'word' };
      if (!/\.en_/.test(model)) { opts.task = 'transcribe'; if (language) opts.language = language; }
      const out = await transcriber(audio.subarray(from, to), opts);
      heard = out.text || '';
      if (debug) post({ type: 'debug', index: k, chunks: out.chunks });
      words = (out.chunks || []).map((c) => ({
        text: String(c.text || '').trim(),
        start: ws + (c.timestamp && c.timestamp[0] != null ? c.timestamp[0] : 0),
        end: ws + (c.timestamp && c.timestamp[1] != null ? c.timestamp[1] : (c.timestamp ? c.timestamp[0] : 0)),
      })).filter((w) => w.text && !/^\[.*\]$|^\(.*\)$|^♪+$/.test(w.text));
      // A runaway loop ("la la la …" hundreds of times) is never real singing.
      if (words.length > (we - ws) * 6) words = [];
      // Words Whisper couldn't place get squashed against the end of the window or into the
      // silent padding after the song ends; neither is a real time.
      words = words.filter((w) => w.start < we - 0.05 && !(w.end - w.start < 0.02 && w.start > we - 0.5));
      words = words.filter((w) => { const mid = (w.start + w.end) / 2; return mid >= keepFrom && mid < keepTo; });
      words = dropHallucinations(words);
    }
    all.push(...words);
    post({ type: 'window', index: k, count, words, heard });
  }
  post({ type: 'done', words: all, seconds: (performance.now() - t0) / 1000 });
}

self.addEventListener('message', async (e) => {
  if (!e.data || e.data.type !== 'run') return;
  try { await run(e.data); }
  catch (err) { post({ type: 'error', message: (err && err.message) || String(err) }); }
});
