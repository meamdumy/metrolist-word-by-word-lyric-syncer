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

import { getModel, getModels, stored, forget, modelDir, fileName, threads, rest } from './models.js';

env.allowLocalModels = false;

const SR = 16000;
let WINDOW = 30;     // seconds Whisper sees at once
let STEP = 25;       // windows overlap; each keeps the words in its middle
let asr = null, asrKey = '';

function post(msg) { self.postMessage(msg); }

const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', q4f16: '_q4f16' };

/* transformers.js asks this cache for every file. The browser's own Cache Storage refuses single files
 * this big, so they live in the private file system instead (models.js). */
const diskCache = {
  async match(req) {
    const file = await stored(req);
    return file ? new Response(file, { headers: { 'content-length': String(file.size) } }) : undefined;
  },
  async put(req, res) {
    const dir = await modelDir;
    if (!dir) return;
    try {                                            // the small files: settings, vocabulary
      const buf = new Uint8Array(await res.arrayBuffer()), name = fileName(req), fh = await dir.getFileHandle(name, { create: true });
      if (fh.createSyncAccessHandle) { const h = await fh.createSyncAccessHandle(); h.truncate(0); h.write(buf, { at: 0 }); h.close(); }
      else { const w = await fh.createWritable(); await w.write(buf); await w.close(); }
      await dir.getFileHandle(name + '.ok', { create: true });
    } catch { /* it will be fetched again next time */ }
  },
};
const ready = modelDir.then((dir) => { if (dir) { env.useBrowserCache = false; env.useCustomCache = true; env.customCache = diskCache; } return !!dir; });

const modelUrls = (model, dtype) => ['encoder_model', 'decoder_model_merged'].map((n) => `https://huggingface.co/${model}/resolve/main/onnx/${n}${SUFFIX[dtype[n]]}.onnx`);
async function fetchAhead(urls) { if (await ready) await getModels(urls, post); }

async function load(model, device, dtype, gentle) {
  const key = model + '|' + device + '|' + JSON.stringify(dtype);
  if (asr && asrKey === key) return asr;
  if (asr && asr.dispose) { try { await asr.dispose(); } catch { /* ignore */ } }
  asr = null;
  env.backends.onnx.wasm.numThreads = threads(gentle);
  const urls = modelUrls(model, dtype);
  post({ type: 'status', stage: 'download' });
  await fetchAhead(urls);
  post({ type: 'status', stage: 'model' });
  try { asr = await pipeline('automatic-speech-recognition', model, { device, dtype }); }
  catch (e) {
    if (/protobuf|parse|invalid model|unexpected end|checksum/i.test(String(e && e.message))) {
      for (const u of urls) await forget(u);        // a damaged download: start clean
      throw new Error('The saved model was damaged, so it was removed. Start again to download a fresh copy.');
    }
    throw e;
  }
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

async function run({ model, device, dtype, audio, language, win, step, debug, gentle, part }) {
  const t0 = performance.now();
  WINDOW = win || 30; STEP = step || 25;
  const transcriber = await load(model, device, dtype, gentle);
  const total = audio.length / SR;
  const count = Math.max(1, Math.ceil(Math.max(0, total - (WINDOW - STEP)) / STEP));
  const all = [];
  post({ type: 'status', stage: 'transcribe' });
  for (let k = 0; k < count; k++) {
    if (part && k % part.of !== part.index) continue;            // another listener has this stretch
    const began = performance.now(), ws = k * STEP, we = Math.min(total, ws + WINDOW);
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
    if (k + 1 < count) await rest(gentle, performance.now() - began);
  }
  post({ type: 'done', words: all, seconds: (performance.now() - t0) / 1000 });
}

/* ---------- forced alignment (WhisperX's method: wav2vec2 CTC + trellis/backtrack) ---------- */
const CTC_ID = 'Xenova/wav2vec2-base-960h';   // ONNX version of WhisperX's English align model (WAV2VEC2_ASR_BASE_960H)
let ctc = null, ctcProc = null, vocab = null, ctcKey = '', ctcDevice = 'wasm';
async function loadCTC(dtype, gpu, gentle) {
  dtype = dtype || (gpu ? 'fp16' : 'q8');   // fp16 times words the same as fp32 (checked against WhisperX); q8 is quicker on a processor
  const device = gpu ? 'webgpu' : 'wasm', key = dtype + '|' + device;
  if (ctc && ctcKey === key) return;
  if (ctc && ctc.dispose) { try { await ctc.dispose(); } catch { /* ignore */ } }
  ctc = null; ctcKey = key; ctcDevice = device;
  env.backends.onnx.wasm.numThreads = threads(gentle);
  post({ type: 'status', stage: 'align-model' });
  await fetchAhead([`https://huggingface.co/${CTC_ID}/resolve/main/onnx/model${SUFFIX[dtype]}.onnx`]);
  ctcProc = await AutoProcessor.from_pretrained(CTC_ID);
  ctc = await AutoModelForCTC.from_pretrained(CTC_ID, { device, dtype });
  vocab = JSON.parse(await (await getModel(`https://huggingface.co/${CTC_ID}/resolve/main/vocab.json`)).text());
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

async function alignLines({ audio, lines, dtype, normalize, gpu, gentle }) {
  if (!gpu && asr && asr.dispose) { try { await asr.dispose(); } catch { /* ignore */ } asr = null; asrKey = ''; }          // Whisper has done its part: make room
  try {
    await loadCTC(dtype, gpu, gentle);
    if (gpu) await ctc({ input_values: new Tensor('float32', new Float32Array(SR), [1, SR]) });   // graphics card check
  } catch (e) {
    if (!gpu) throw e;
    await loadCTC(dtype, false, gentle);                    // some graphics cards can't run it: the processor always can
  }
  post({ type: 'status', stage: 'align' });
  const blank = vocab['<pad>'] !== undefined ? vocab['<pad>'] : 0, out = [];
  for (let li = 0; li < lines.length; li++) {
    const began = performance.now(), ln = lines[li], text = String(ln.text || '').trim();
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
    if (words.length) await rest(gentle, performance.now() - began);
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
