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

ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
ort.env.logLevel = 'error';

const MODELS = {
  elysy: { url: 'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals_fp16weights.onnx' },
  lrcgen: { url: 'https://huggingface.co/LeeAeron/uvr_mdx-net/resolve/main/UVR-MDX-NET-Inst_HQ_3.onnx' },
};

const post = (m, t) => self.postMessage(m, t || []);

/* ---------- model files: same private-file-system store the Whisper worker uses ---------- */
const modelDir = (async () => {
  try { const root = await navigator.storage.getDirectory(); return await root.getDirectoryHandle('models', { create: true }); }
  catch (e) { return null; }
})();
const fileName = (url) => String(url).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180);

async function modelBytes(url) {
  const dir = await modelDir, name = fileName(url);
  if (dir) {
    try {
      await dir.getFileHandle(name + '.ok');
      return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
    } catch (e) { /* not stored yet */ }
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Couldn’t download the vocal model (${res.status}). Check your connection and try again.`);
  const total = +res.headers.get('content-length') || 0;
  let writer = null;
  if (dir) { try { writer = await (await dir.getFileHandle(name, { create: true })).createWritable(); } catch (e) { writer = null; } }
  const reader = res.body.getReader(), parts = [];
  let got = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (writer) { try { await writer.write(value); } catch (e) { writer = null; } }
    const now = performance.now();
    if (now - lastPost > 150) { post({ type: 'download', loaded: got, total }); lastPost = now; }
  }
  post({ type: 'download', loaded: got, total: total || got });
  if (writer) { try { await writer.close(); await dir.getFileHandle(name + '.ok', { create: true }); } catch (e) { /* keep going */ } }
  const out = new Uint8Array(got);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

let session = null, sessionKey = '', device = '';
async function getSession(engine, preferGpu) {
  const key = engine + '|' + preferGpu;
  if (session && sessionKey === key) return session;
  if (session) { try { await session.release(); } catch (e) { /* ignore */ } session = null; }
  post({ type: 'status', stage: 'download' });
  let bytes = await modelBytes(MODELS[engine].url);
  post({ type: 'status', stage: 'model' });
  // The Demucs export does part of its inverse STFT in 64-bit floats, which onnxruntime-web can't run.
  if (engine === 'elysy') bytes = doublesToFloats(bytes).bytes;
  const tries = preferGpu && typeof navigator !== 'undefined' && navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr = null;
  for (const ep of tries) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
      device = ep; sessionKey = key;
      return session;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Couldn’t start the vocal model');
}

/* ---------- ELYSY: Demucs v4 (STFT is inside the model) ---------- */
async function demucs(sess, L, R) {
  const SEG = 343980, overlap = Math.floor(SEG / 4), stride = SEG - overlap, total = L.length;
  const trans = Math.floor(SEG * 0.25), win = new Float32Array(SEG).fill(1);
  for (let i = 0; i < trans; i++) { const f = trans > 1 ? i / (trans - 1) : 1; win[i] = f; win[SEG - 1 - i] = f; }
  const n = Math.max(1, Math.ceil(total / stride));
  const outL = new Float32Array(total), outR = new Float32Array(total), weight = new Float32Array(total);
  const input = new Float32Array(2 * SEG);
  for (let c = 0; c < n; c++) {
    const start = c * stride, end = Math.min(start + SEG, total), len = end - start;
    input.fill(0); input.set(L.subarray(start, end), 0); input.set(R.subarray(start, end), SEG);
    const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', input, [1, 2, SEG]) });
    const stems = res[sess.outputNames[0]].data;              // [1, 4, 2, SEG]; row 3 = vocals
    const vL = 3 * 2 * SEG, vR = vL + SEG;
    for (let i = 0; i < len; i++) {
      const w = win[i];
      outL[start + i] += stems[vL + i] * w; outR[start + i] += stems[vR + i] * w; weight[start + i] += w;
    }
    post({ type: 'progress', done: c + 1, total: n });
  }
  const vocals = new Float32Array(total);
  for (let i = 0; i < total; i++) vocals[i] = (outL[i] + outR[i]) / 2 / Math.max(weight[i], 1e-8);
  return vocals;
}

/* ---------- LRCGen: UVR MDX-Net (spectrogram model), as audio-separator runs it ---------- */
const MDX = { nFFT: 6144, hop: 1024, dimF: 3072, dimT: 256, compensate: 1.022, overlap: 0.25 };
async function mdx(sess, L, R) {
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
    const end = Math.min(i + chunk, ML), actual = end - i;
    cL.fill(0); cR.fill(0); cL.set(mL.subarray(i, end)); cR.set(mR.subarray(i, end));
    const sL = stft(cL, dimF), sR = stft(cR, dimF);        // frames = dimT
    const plane = dimF * dimT;
    input.set(sL.re, 0); input.set(sL.im, plane); input.set(sR.re, 2 * plane); input.set(sR.im, 3 * plane);
    for (let p = 0; p < 4; p++) input.fill(0, p * plane, p * plane + 3 * dimT);   // zero the 3 lowest bins
    const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', input, [1, 4, dimF, dimT]) });
    const o = res[sess.outputNames[0]].data;
    const tL = istft(o.subarray(0, plane), o.subarray(plane, 2 * plane), dimF, dimT);
    const tR = istft(o.subarray(2 * plane, 3 * plane), o.subarray(3 * plane, 4 * plane), dimF, dimT);
    for (let j = 0; j < actual; j++) {
      const w = actual > 1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * j / (actual - 1)) : 1;   // np.hanning
      resL[i + j] += tL[j] * w; resR[i + j] += tR[j] * w; div[i + j] += w;
    }
    post({ type: 'progress', done: ++c, total: n });
  }
  const vocals = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const d = div[trim + i] > 1e-8 ? div[trim + i] : 1;
    const instL = resL[trim + i] / d * compensate, instR = resR[trim + i] / d * compensate;
    vocals[i] = ((L[i] - instL) + (R[i] - instR)) / 2;
  }
  return vocals;
}

async function run({ engine, left, right, preferGpu }) {
  if (!MODELS[engine]) throw new Error('Unknown vocal model');
  let sess = await getSession(engine, preferGpu !== false);
  post({ type: 'status', stage: 'separate', device });
  const go = (s) => (engine === 'elysy' ? demucs(s, left, right) : mdx(s, left, right));
  let vocals;
  try { vocals = await go(sess); }
  catch (e) {
    if (device !== 'webgpu') throw e;
    // Some graphics cards can't run every layer: the processor always can.
    sess = await getSession(engine, false);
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
