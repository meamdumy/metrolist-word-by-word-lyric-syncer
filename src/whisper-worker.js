/* Whisper Lyric Fetcher — Whisper speech-to-text worker (runs in the browser, nothing is uploaded).
 * Messages in:  {type:'run', model, device, audio: Float32Array (16 kHz mono), language}
 * Messages out: {type:'status', stage, text}
 *               {type:'download', file, loaded, total}
 *               {type:'window', index, count, words:[{text,start,end}]}
 *               {type:'done', words, seconds}
 *               {type:'error', message}
 *
 * Forced alignment (as WhisperX does it, with the same English wav2vec2 model):
 * Messages in:  {type:'align', audio: Float32Array (16 kHz mono vocals), lines:[{text, start, end}]}
 * Messages out: {type:'status', stage:'align-model'|'align'} · {type:'align-progress', done, total}
 *               {type:'aligned', lines:[[{text,start,end,score}] | null]}
 */
import { pipeline, env, AutoProcessor, AutoModelForCTC, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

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
  const base = `https://huggingface.co/${model}/resolve/main/onnx/`;
  return prefetchUrls([`${base}encoder_model${SUFFIX[dtype.encoder_model]}.onnx`, `${base}decoder_model_merged${SUFFIX[dtype.decoder_model_merged]}.onnx`]);
}
async function prefetchUrls(urls) {
  if (!(await storageReady)) return;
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

/* ---------- forced alignment (WhisperX's method: wav2vec2 CTC + trellis/backtrack) ---------- */
const CTC_ID = 'Xenova/wav2vec2-base-960h';   // ONNX version of WhisperX's English align model (WAV2VEC2_ASR_BASE_960H)
let ctc = null, ctcProc = null, vocab = null, ctcKey = '', ctcDevice = 'wasm';
async function loadCTC(dtype, gpu) {
  dtype = dtype || 'fp16';   // fp16 times words the same as fp32 (checked against WhisperX) at half the download
  const device = gpu ? 'webgpu' : 'wasm', key = dtype + '|' + device;
  if (ctc && ctcKey === key) return;
  if (ctc && ctc.dispose) { try { await ctc.dispose(); } catch (e) { /* ignore */ } }
  ctc = null; ctcKey = key; ctcDevice = device;
  post({ type: 'status', stage: 'align-model', text: 'Loading the word aligner' });
  await prefetchUrls([`https://huggingface.co/${CTC_ID}/resolve/main/onnx/model${SUFFIX[dtype]}.onnx`]);
  ctcProc = await AutoProcessor.from_pretrained(CTC_ID);
  ctc = await AutoModelForCTC.from_pretrained(CTC_ID, { device, dtype });
  vocab = await (await fetch(`https://huggingface.co/${CTC_ID}/resolve/main/vocab.json`)).json();
}

/** Characters of one line → CTC token ids, with the word each token belongs to (−1 = word gap). */
function lineTokens(words) {
  const delim = vocab['|'], tokens = [], owner = [];
  words.forEach((w, wi) => {
    const chars = [...w.toUpperCase()].filter((c) => c !== '|' && vocab[c] !== undefined);
    if (!chars.length) return;                      // e.g. "2" or "—": timed from its neighbours later
    if (tokens.length) { tokens.push(delim); owner.push(-1); }
    for (const c of chars) { tokens.push(vocab[c]); owner.push(wi); }
  });
  return { tokens, owner };
}

/** Best monotonic path of the tokens through the frames — WhisperX's get_trellis + backtrack, line for line. */
function forcedPath(em, T, V, tokens, blank) {
  const J = tokens.length, W = J + 1, tr = new Float64Array((T + 1) * W);
  tr[0] = 0;
  for (let t = 1; t <= T; t++) tr[t * W] = tr[(t - 1) * W] + em[(t - 1) * V + blank];   // cumsum of blanks
  for (let j = 1; j <= J; j++) tr[j] = -Infinity;                                       // trellis[0, -J:] = -inf
  for (let t = Math.max(0, T + 1 - J); t <= T; t++) tr[t * W] = Infinity;               // trellis[-J:, 0] = +inf
  for (let t = 0; t < T; t++) {
    const row = t * W, next = row + W, e = t * V;
    for (let j = 1; j <= J; j++) {
      const stay = tr[row + j] + em[e + blank], change = tr[row + j - 1] + em[e + tokens[j - 1]];
      tr[next + j] = stay > change ? stay : change;
    }
  }
  // The path may finish before the window ends: start from the best frame for the last token.
  let tStart = 0, best = -Infinity;
  for (let t = 0; t <= T; t++) if (tr[t * W + J] > best) { best = tr[t * W + J]; tStart = t; }
  const path = [];                                   // [{tok, frame, prob}]
  let j = J;
  for (let t = tStart; t > 0; t--) {
    const e = (t - 1) * V;
    const stay = tr[(t - 1) * W + j] + em[e + blank], change = tr[(t - 1) * W + j - 1] + em[e + tokens[j - 1]];
    const changed = change > stay;
    path.push({ tok: j - 1, frame: t - 1, prob: Math.exp(em[e + (changed ? tokens[j - 1] : blank)]) });
    if (changed) { j--; if (j === 0) return path.reverse(); }
  }
  return null;                                       // couldn't fit every letter
}

// float16 → float32 (logits come back as half floats from the fp16 model on the graphics card)
function halfToFloat(h) {
  const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + f / 1024);
}
function logitsF32(t) {
  if (t.type !== 'float16') return t.data;
  const d = t.data;
  if (typeof Float16Array !== 'undefined' && d instanceof Float16Array) return Float32Array.from(d);
  const out = new Float32Array(d.length);
  for (let i = 0; i < d.length; i++) out[i] = halfToFloat(d[i]);
  return out;
}

async function alignLines({ audio, lines, dtype, normalize, gpu }) {
  try {
    await loadCTC(dtype, gpu);
    if (gpu) await ctc({ input_values: new Tensor('float32', new Float32Array(SR), [1, SR]) });   // graphics card check
  } catch (e) {
    if (!gpu) throw e;
    await loadCTC(dtype, false);                    // some graphics cards can't run it: the processor always can
  }
  post({ type: 'status', stage: 'align', text: 'Lining up the words' });
  const blank = vocab['<pad>'] !== undefined ? vocab['<pad>'] : 0, out = [];
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li], text = String(ln.text || '').trim();
    const s = Math.max(0, Math.floor(ln.start * SR)), e = Math.min(audio.length, Math.ceil(ln.end * SR));
    const words = text.split(/\s+/).filter(Boolean);
    let result = null;
    if (words.length && e - s >= 0.3 * SR) {
      const { tokens, owner } = lineTokens(words);
      const slice = audio.slice(s, e);
      // WhisperX feeds its torchaudio model the raw waveform; normalize:true uses the Hugging Face preprocessor instead.
      const inputs = normalize ? await ctcProc(slice) : { input_values: new Tensor('float32', slice, [1, slice.length]) };
      const { logits } = await ctc(inputs);
      const T = logits.dims[1], V = logits.dims[2], L = logitsF32(logits);
      if (tokens.length && tokens.length <= T) {
        const em = new Float32Array(T * V);       // log-softmax per frame
        for (let t = 0; t < T; t++) {
          let mx = -Infinity; for (let v = 0; v < V; v++) mx = Math.max(mx, L[t * V + v]);
          let sum = 0; for (let v = 0; v < V; v++) sum += Math.exp(L[t * V + v] - mx);
          const lse = mx + Math.log(sum);
          for (let v = 0; v < V; v++) em[t * V + v] = L[t * V + v] - lse;
        }
        const path = forcedPath(em, T, V, tokens, blank);
        if (path) {
          const ratio = (e - s) / SR / T, base = s / SR;
          const span = words.map(() => ({ f0: Infinity, f1: -1, p: 0, n: 0 }));
          for (const pt of path) {
            const wi = owner[pt.tok]; if (wi < 0) continue;
            const sp = span[wi];
            sp.f0 = Math.min(sp.f0, pt.frame); sp.f1 = Math.max(sp.f1, pt.frame + 1); sp.p += pt.prob; sp.n++;
          }
          result = words.map((w, wi) => {
            const sp = span[wi];
            return sp.n ? { text: w, start: base + sp.f0 * ratio, end: base + sp.f1 * ratio, score: sp.p / sp.n } : { text: w, start: null, end: null, score: null };
          });
          for (let i = 0; i < result.length; i++) {      // words with no letters take their neighbours' time
            if (result[i].start != null) continue;
            const prev = result.slice(0, i).reverse().find((r) => r.end != null), next = result.slice(i + 1).find((r) => r.start != null);
            result[i].start = prev ? prev.end : next ? next.start : base;
            result[i].end = next ? next.start : result[i].start + 0.2;
          }
        }
      }
    }
    out.push(result);
    post({ type: 'align-progress', done: li + 1, total: lines.length });
  }
  post({ type: 'aligned', lines: out });
}

self.addEventListener('message', async (e) => {
  if (!e.data) return;
  try {
    if (e.data.type === 'run') await run(e.data);
    else if (e.data.type === 'align') await alignLines(e.data);
  } catch (err) { post({ type: 'error', message: (err && err.message) || String(err) }); }
});
