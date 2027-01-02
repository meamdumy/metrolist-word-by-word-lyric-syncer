/* Whisper Lyric Fetcher — vocal isolation in the browser (nothing is uploaded).
 *
 *   ELYSY pipeline:  Demucs v4 fine-tuned vocals model (htdemucs_ft, vocals specialist)
 *   LRCGen pipeline: UVR MDX-Net Inst HQ 3 (instrumental model; vocals = mix − instrumental)
 *
 * Messages in:  {type:'run', engine:'elysy'|'lrcgen', left: Float32Array, right: Float32Array}  (44.1 kHz)
 * Messages out: {type:'download', loaded, total} · {type:'status', stage, device}
 *               {type:'progress', done, total} · {type:'done', vocals: Float32Array (mono 44.1 kHz), device}
 *               {type:'error', message}
 */
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';
import { makeSTFT } from './stft.js';
import { doublesToFloats } from './onnx-patch.js';
import { cutRebuild, rebuild, SPEC, TIME } from './demucs-tail.js';
import { getModel, forget, threads, rest } from './models.js';

ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
ort.env.logLevel = 'error';

const MODELS = {
  elysy: { url: 'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals_fp16weights.onnx' },
  lrcgen: { url: 'https://huggingface.co/LeeAeron/uvr_mdx-net/resolve/main/UVR-MDX-NET-Inst_HQ_3.onnx' },
};

const post = (m, t) => self.postMessage(m, t || []);

/** The Android app's native engine: no 4 GB ceiling, and every fast core. Same model, same numbers in and out. */
async function nativeSession(engine, key, gentle) {
  const name = engine === 'elysy' ? 'elysy-2' : 'lrcgen-1';
  const ask = async (what, q = {}, body = null) => {
    const r = await fetch(`/engine/${what}?${new URLSearchParams({ model: name, ...q })}`, { method: 'POST', headers: { 'X-Key': key }, body });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `engine ${r.status}`);
    return r;
  };
  const how = { plain: engine === 'elysy' ? 1 : 0, gentle: gentle ? 1 : 0 };
  let got = await (await ask('open', how)).json();
  if (got.missing) { await ask('model', {}, new Blob([await modelFile(engine)])); got = await (await ask('open', how)).json(); }
  if (!got.ok) throw new Error('the native engine did not start');
  return {
    native: true, release: () => ask('close').catch(() => {}),
    async step(x, shape, want) {
      const r = await ask('step', { shape: JSON.stringify(shape), want: JSON.stringify(want) }, x), dims = JSON.parse(r.headers.get('X-Dims')), all = new Float32Array(await r.arrayBuffer()); let o = 0;
      return want.map(([, a, b], i) => { const n = b ? b - a : dims[i].reduce((p, c) => p * c, 1); o += n; return { dims: dims[i], data: all.subarray(o - n, o) }; });
    },
  };
}
/** One step on whichever engine is open. want: [[output, from, to]…], to = 0 for all of it. */
async function infer(sess, x, shape, want) {
  if (sess.native) return sess.step(x, shape, want);
  const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', x, shape) });
  return want.map(([name, a, b]) => { const t = res[name === '*' ? sess.outputNames[0] : name]; return { dims: t.dims, data: b ? t.data.subarray(a, b) : t.data }; });
}
async function modelFile(engine) {
  let last = 0;
  const file = await getModel(MODELS[engine].url, (loaded, total) => {
    const now = performance.now();
    if (now - last > 120 || loaded === total) { last = now; post({ type: 'download', loaded, total }); }
  });
  const bytes = new Uint8Array(await file.arrayBuffer());
  post({ type: 'status', stage: 'model' });
  // Demucs: the unrolled inverse STFT comes off (see demucs-tail.js), and so do any 64-bit constants left elsewhere.
  return engine === 'elysy' ? doublesToFloats(cutRebuild(bytes).bytes).bytes : bytes;
}

let session = null, sessionKey = '', device = '';
async function getSession(engine, preferGpu, gentle, lean, key) {
  const id = engine + '|' + preferGpu + '|' + !!key;
  if (session && sessionKey === id) return session;
  if (session) { try { await session.release(); } catch { /* ignore */ } session = null; }
  post({ type: 'status', stage: 'download' });
  if (key) {
    try { session = await nativeSession(engine, key, gentle); device = 'native'; sessionKey = id; return session; }
    catch (e) { console.warn('native engine:', e.message); if (/download|connection|space/i.test(e.message)) throw e; }          // then the browser's own
  }
  ort.env.wasm.numThreads = threads(gentle);
  const bytes = await modelFile(engine);
  const tries = preferGpu && typeof navigator !== 'undefined' && navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr = null;
  for (const ep of tries) {
    try {
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: [ep],
        // On a processor, optimizing Demucs triples its memory (2.4 GB against 0.8) and doesn't make it any faster.
        graphOptimizationLevel: engine === 'elysy' && ep === 'wasm' ? 'disabled' : 'all', ...(lean ? { enableCpuMemArena: false, enableMemPattern: false } : {}) });
      device = ep; sessionKey = id;
      return session;
    } catch (e) { lastErr = e; }
  }
  if (/protobuf|parse|invalid model/i.test(String(lastErr && lastErr.message))) {
    await forget(MODELS[engine].url);
    throw new Error('The saved vocal model was damaged, so it was removed. Start again to download a fresh copy.');
  }
  throw lastErr || new Error('The vocal model couldn’t start.');
}

/* ---------- ELYSY: Demucs v4 (STFT is inside the model) ---------- */
async function demucs(sess, L, R, gentle) {
  const SEG = 343980, overlap = Math.floor(SEG / 4), stride = SEG - overlap, total = L.length;
  const trans = Math.floor(SEG * 0.25), win = new Float32Array(SEG).fill(1);
  for (let i = 0; i < trans; i++) { const f = trans > 1 ? i / (trans - 1) : 1; win[i] = f; win[SEG - 1 - i] = f; }
  const n = Math.max(1, Math.ceil(total / stride));
  const outL = new Float32Array(total), outR = new Float32Array(total), weight = new Float32Array(total);
  const input = new Float32Array(2 * SEG);
  for (let c = 0; c < n; c++) {
    const began = performance.now(), start = c * stride, end = Math.min(start + SEG, total), len = end - start;
    input.fill(0); input.set(L.subarray(start, end), 0); input.set(R.subarray(start, end), SEG);
    const size = 4 * 2049 * 340, from = 3 * 2 * SEG;                                       // [1, 4 sources, 2 channels, re/im, bins, frames]; source 3 = vocals
    const [spec, wave] = await infer(sess, input, [1, 2, SEG], [[SPEC, 3 * size, 4 * size], [TIME, from, from + 2 * SEG]]);
    const [sL, sR] = rebuild(spec.data, 340, SEG), vL = 0, vR = SEG, stems = wave.data;     // the waveform half, added to the rebuilt sound
    for (let i = 0; i < len; i++) {
      const w = win[i];
      outL[start + i] += (stems[vL + i] + sL[i]) * w; outR[start + i] += (stems[vR + i] + sR[i]) * w; weight[start + i] += w;
    }
    post({ type: 'progress', done: c + 1, total: n });
    if (c + 1 < n) await rest(gentle, performance.now() - began);
  }
  const vocals = new Float32Array(total);
  for (let i = 0; i < total; i++) vocals[i] = (outL[i] + outR[i]) / 2 / Math.max(weight[i], 1e-8);
  return vocals;
}

/* ---------- LRCGen: UVR MDX-Net (spectrogram model), as audio-separator runs it ---------- */
const MDX = { nFFT: 6144, hop: 1024, dimF: 3072, dimT: 256, compensate: 1.022, overlap: 0.25 };
async function mdx(sess, L, R, gentle) {
  const { nFFT, hop, dimF, dimT, compensate, overlap } = MDX;
  const chunk = hop * (dimT - 1), trim = nFFT / 2, gen = chunk - 2 * trim;
  const len = L.length, pad = gen + trim - (len % gen), ML = trim + len + pad;
  const mL = new Float32Array(ML), mR = new Float32Array(ML);
  mL.set(L, trim); mR.set(R, trim);
  const step = Math.floor((1 - overlap) * chunk);
  const resL = new Float32Array(ML), resR = new Float32Array(ML), div = new Float32Array(ML);
  const { stft, istft } = makeSTFT(nFFT, hop);
  const cL = new Float32Array(chunk), cR = new Float32Array(chunk), input = new Float32Array(4 * dimF * dimT);
  const n = Math.ceil(ML / step);
  let c = 0;
  for (let i = 0; i < ML; i += step) {
    const began = performance.now(), end = Math.min(i + chunk, ML), actual = end - i;
    cL.fill(0); cR.fill(0); cL.set(mL.subarray(i, end)); cR.set(mR.subarray(i, end));
    const sL = stft(cL, dimF), sR = stft(cR, dimF);        // frames = dimT
    const plane = dimF * dimT;
    input.set(sL.re, 0); input.set(sL.im, plane); input.set(sR.re, 2 * plane); input.set(sR.im, 3 * plane);
    for (let p = 0; p < 4; p++) input.fill(0, p * plane, p * plane + 3 * dimT);   // zero the 3 lowest bins
    const o = (await infer(sess, input, [1, 4, dimF, dimT], [['*', 0, 0]]))[0].data;
    const tL = istft(o.subarray(0, plane), o.subarray(plane, 2 * plane), dimF, dimT);
    const tR = istft(o.subarray(2 * plane, 3 * plane), o.subarray(3 * plane, 4 * plane), dimF, dimT);
    for (let j = 0; j < actual; j++) {
      const w = actual > 1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * j / (actual - 1)) : 1;   // np.hanning
      resL[i + j] += tL[j] * w; resR[i + j] += tR[j] * w; div[i + j] += w;
    }
    post({ type: 'progress', done: ++c, total: n });
    await rest(gentle, performance.now() - began);
  }
  const vocals = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const d = div[trim + i] > 1e-8 ? div[trim + i] : 1;
    const instL = resL[trim + i] / d * compensate, instR = resR[trim + i] / d * compensate;
    vocals[i] = ((L[i] - instL) + (R[i] - instR)) / 2;
  }
  return vocals;
}

async function run({ engine, left, right, preferGpu, gentle, lean, key }) {
  if (!MODELS[engine]) throw new Error('Unknown vocal model');
  let sess = await getSession(engine, preferGpu !== false, gentle, lean, key);
  post({ type: 'status', stage: 'separate', device });
  const go = (s) => (engine === 'elysy' ? demucs(s, left, right, gentle) : mdx(s, left, right, gentle));
  let vocals;
  try { vocals = await go(sess); }
  catch (e) {
    if (device !== 'webgpu' && device !== 'native') throw e;
    console.warn(device, 'engine:', e.message);                        // the browser's processor path is the last resort
    sess = await getSession(engine, false, gentle, lean);
    post({ type: 'status', stage: 'separate', device });
    vocals = await go(sess);
  }
  post({ type: 'done', vocals, device }, [vocals.buffer]);
}

self.addEventListener('message', async (e) => {
  if (!e.data || e.data.type !== 'run') return;
  try { await run(e.data); }
  catch (err) { post({ type: 'error', message: (err && err.message) || String(err) }); }
});
