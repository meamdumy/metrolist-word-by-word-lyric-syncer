/* The queue of songs being worked on: get the sound, (take the music away), listen, find the lyrics, time the words.
 * Cancelling stops the workers outright, and they're shut down soon after the last song, so nothing keeps using
 * the graphics card or memory. */
import * as C from '../core.js';
import * as R from '../rows.js';
import { emit, say, app, size } from './base.js';
import { prefs } from './prefs.js';
import { hw, hwReady, noGpu, choice, plan, bestModel, engineOf, learnSpeed, inPieces, listeners } from './device.js';
import { makeDoc, addDoc, commit, loadSound, persist, trying } from './store.js';
import { find, rank, nameParts } from './lyrics.js';
import { fetchAudio } from './youtube.js';
import { cut, Joiner, Track, PIECE } from './pieces.js';

export const jobs = [];
const HZ = 16000;
class Stopped extends Error {}

/* ---------- workers ---------- */
const workers = {}, files = { hear: 'whisper-worker.js', split: 'separator-worker.js' };
let idle = 0;
/** The app's native engine keeps its model open between steps: let go of it when the voice work ends. */
function freeNative() { if (app && app.engineKey) fetch('/engine/close', { method: 'POST', headers: { 'X-Key': app.engineKey() } }).catch(() => {}); }
function stopWorkers() { if (workers.split) freeNative(); for (const k in workers) { workers[k].terminate(); delete workers[k]; } }
/** Share work between n listeners. The first starts alone, so the model is only downloaded once; the rest join when it's
 *  ready. Whatever one of them can't finish, the first does afterwards. one(name, index, ready) → promise. */
async function side(n, one) {
  let go; const ready = new Promise((r) => { go = r; }), first = one('hear', 0, go); first.catch(go);
  const rest = Array.from({ length: n - 1 }, (_, i) => ready.then(() => one('hear' + (i + 1), i + 1, () => {})).then((v) => ({ v }), (e) => ({ e })));
  const out = [await first];
  for (const [i, x] of (await Promise.all(rest)).entries()) { if (x.e instanceof Stopped) throw x.e; out.push(x.e ? await one('hear', i + 1, () => {}) : x.v); }
  for (const k in workers) if (/^hear\d/.test(k)) { workers[k].terminate(); delete workers[k]; }
  return out;
}
function ask(which, msg, move, signal, heardBack) {
  return new Promise((res, rej) => {
    if (signal.aborted) { rej(new Stopped()); return; }
    clearTimeout(idle);
    let w = workers[which];
    if (!w) {
      try { w = workers[which] = new Worker(files[which.replace(/\d+$/, '')], { type: 'module' }); }
      catch { rej(new Error('This browser can’t run the listening models. Use an up-to-date Chrome, Edge, Firefox or Safari.')); return; }
    }
    const off = () => signal.removeEventListener('abort', stop);
    const stop = () => { w.terminate(); delete workers[which]; off(); rej(new Stopped()); };
    signal.addEventListener('abort', stop);
    w.onmessage = ({ data: m }) => {
      if (m.type === 'done' || m.type === 'aligned') { off(); res(m); }
      else if (m.type === 'error') { off(); rej(new Error(m.message)); }
      else heardBack(m);
    };
    w.onerror = (e) => { e.preventDefault(); w.terminate(); delete workers[which]; off(); rej(new Error(e.message || (navigator.onLine ? 'The listening model stopped. This device may be out of memory: try a smaller model.' : 'You’re offline, and the listening tools aren’t on this device yet.'))); };
    w.postMessage(msg, move || []);
  });
}

/* ---------- sound ---------- */
/** Decode straight to the rate that's needed: on a phone this is a tenth of the memory of decoding in full first. */
export async function decode(blob, rate) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Ctx) throw new Error('This browser can’t read sound files.');
  const buf = await blob.arrayBuffer();
  try { return await new Ctx(2, 1, rate).decodeAudioData(buf); }
  catch { throw new Error('This browser can’t play that file. MP3, M4A and WAV work everywhere.'); }
}
function mono(ab) {
  const a = ab.getChannelData(0); if (ab.numberOfChannels < 2) return a.slice();
  const b = ab.getChannelData(1), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
  return out;
}
/** Loudness over time, stretched so quiet verses and loud choruses look different even in heavily mastered songs. */
export const shapeOf = async (blob) => { const t = await track(blob); return { peaks: peaksOf(t.mix), length: t.length }; };
export function peaksOf(x, n = 600) {
  const step = x.length / n, raw = Array.from({ length: n }, (_, i) => {
    let sum = 0, c = 0; for (let k = Math.floor(i * step), e = Math.floor((i + 1) * step), s = Math.max(1, (e - k) >> 9); k < e; k += s) { sum += x[k] * x[k]; c++; }
    return Math.sqrt(sum / Math.max(1, c));
  });
  const sorted = [...raw].sort((p, q) => p - q), lo = sorted[Math.floor(n * .08)] * .8, hi = sorted[Math.floor(n * .985)] || 1e-4;
  return Uint8Array.from(raw, (m) => Math.round(255 * Math.min(1, .06 + .94 * Math.max(0, (m - lo) / Math.max(1e-6, hi - lo)) ** 1.15)));
}
/** The song as one 16 kHz track, for the listening models. Pieces hold one unpacked MB at a time. */
export async function track(blob, show = () => {}) {
  const ps = inPieces() ? await cut(blob, { size: prefs.pieceMb * PIECE }) : null;
  if (ps && ps.length > 1) {
    try {
      const j = new Joiner(HZ), t = new Track(ps.reduce((n, p) => n + p.seconds, 0), HZ);
      for (let i = 0; i < ps.length; i++) {
        show({ pct: i / ps.length, detail: `Opening the sound: piece ${i + 1} of ${ps.length}` });
        const ab = await decode(ps[i].blob, HZ), ch = [ab.getChannelData(0)], { from, at } = j.add(ch, ps[i]);
        t.put(mono(ab).subarray(from), at);
      }
      const mix = t.done(); return { mix, length: mix.length / HZ, pieces: ps.length };
    } catch { /* this browser won't open that kind of piece: the whole song, then */ }
  }
  const ab = await decode(blob, HZ); return { mix: mono(ab), length: ab.duration, pieces: 1 };
}
async function to16k(x, from) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext, c = new Ctx(1, Math.max(1, Math.ceil(x.length / from * HZ)), HZ);
  const b = c.createBuffer(1, x.length, from); b.copyToChannel(x, 0);
  const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start();
  return (await c.startRendering()).getChannelData(0).slice();
}

/* ---------- the steps ---------- */
function left(done, began) {
  if (done < 0.06) return '';
  const s = (performance.now() - began) / 1000 * (1 / done - 1);
  return `, about ${s < 60 ? Math.max(1, Math.ceil(s)) + ' s' : Math.ceil(s / 60) + ' min'} left`;
}
const fetching = (what, m) => ({ pct: m.total ? m.loaded / m.total : null, detail: m.total ? `Getting ${what}: ${size(m.loaded / 1e6)} of ${size(m.total / 1e6)}. Only needed once.` : `Getting ${what}` });
const gpuTrouble = (e) => hw.gpu && !(e instanceof Stopped) && /gpu|adapter|device|shader|buffer|memory|alloc|lost/i.test(String(e && e.message));

/** The model's engine is full. A browser gives it 4 GB at most, whatever the device has. */
const tooBig = (e) => !(e instanceof Stopped) && /bad_alloc|out of memory|allocation failed|memory access|could not allocate|array buffer|stack size|unreachable|listening model stopped/i.test(String(e && e.message));
/** Engine messages are for programmers; say what it means instead. */
function plainly(e) {
  const m = String((e && e.message) || e);
  if (tooBig(e)) return 'The model didn’t fit in the memory a browser can use. Pick a lighter choice under Accuracy.';
  return /OrtRun|ERROR_CODE|onnx|ort-wasm|wasm|webgpu|GPUBuffer|undefined|null|is not a/i.test(m) ? 'The listening model stopped unexpectedly. Try again, or pick another choice under Accuracy.' : m;
}
const LIGHTER = { turbo: 'small', medium: 'small', small: 'base', base: 'tiny' };
async function listen(job, audio) {
  const go = async (p) => {
    const stretch = [], n = p.device === 'wasm' ? Math.min(listeners(p.mb), Math.ceil(audio.length / HZ / 25)) : 1; let began = performance.now(), done = 0;
    await side(n, (who, index, ready) => ask(who, { type: 'run', model: p.id, device: p.device, dtype: p.dtype, audio, part: n > 1 ? { index, of: n } : null, language: prefs.lang === 'auto' || /\.en_/.test(p.id) ? null : prefs.lang, gentle: prefs.gentle }, null, job.ctl.signal, (m) => {
      if (m.type === 'download') { if (!index) job.show(fetching(`the ${p.model.name} model`, m)); }
      else if (m.stage === 'model') { if (!index) job.show({ pct: null, detail: `Starting ${p.model.name}` }); }
      else if (m.stage === 'transcribe') { ready(); if (!index) { began = performance.now(); job.show({ pct: 0, detail: 'Listening' }); } }
      else if (m.type === 'window') {
        if (!stretch[m.index]) done++; stretch[m.index] = m.words; const d = done / m.count, now = []; for (let i = m.index; i >= 0 && now.length < 22 && stretch[i]; i--) now.unshift(...stretch[i]);
        job.show({ pct: d, detail: `Listening: ${Math.round(d * 100)}%${left(d, began)}`, live: now.slice(-22).map((w) => (prefs.censor ? C.censorWord(w.text, prefs.censorStyle) : w.text)).join(' ').replace(/ (?=[-,.!?])/g, '') });
      } else if (m.type === 'done' && n === 1) stretch[0] = stretch[0] || m.words;
    }).then((m) => { if (n === 1) stretch.all = m.words; }));
    return stretch.all || stretch.flat();
  };
  let p = job.eng ? plan(bestModel(), prefs.lang) : choice().plan; const asked = p.model.key;
  for (;;) {
    try { if (p.model.key !== asked && job.small) job.warn = `it listened with ${p.model.name}, because ${job.small} didn’t fit in memory.`; return { words: await go(p), name: p.model.name }; }
    catch (e) {
      if (gpuTrouble(e)) { stopWorkers(); noGpu(); job.show({ pct: null, detail: 'The graphics card couldn’t run it. Using the processor instead.' }); p = plan(p.model.gpu ? 'base' : p.model.key, prefs.lang); continue; }
      const less = tooBig(e) && LIGHTER[p.model.key]; if (!less) throw e;
      stopWorkers(); job.small = job.small || p.model.name; p = plan(less, prefs.lang); job.show({ pct: null, detail: `That didn’t fit in memory. Trying ${p.model.name}.` });
    }
  }
}
/** Take the music away from one stretch of sound. */
async function separate(job, eng, L, R2, where) {
  let began = 0; const part = where ? ` (piece ${where[0]} of ${where[1]})` : '', all = (d) => (where ? (where[0] - 1 + d) / where[1] : d);
  const m = await ask('split', { type: 'run', engine: eng.key, left: L, right: R2, preferGpu: hw.gpu, gentle: prefs.gentle, lean: inPieces(), key: app && app.engineKey && !job.plain ? app.engineKey() : '' }, [L.buffer, R2.buffer], job.ctl.signal, (m) => {
    if (m.type === 'download') job.show(fetching(`the ${eng.sep} voice model`, m));
    else if (m.stage === 'model') job.show({ pct: null, detail: `Starting ${eng.sep}` });
    else if (m.stage === 'separate') { document.documentElement.dataset.engine = m.device; began = performance.now(); if (!where || where[0] === 1) job.began = began; job.show({ pct: all(0), detail: 'Taking the music away' + part }); }
    else if (m.type === 'progress') { const d = all(m.done / m.total); job.show({ pct: d, detail: `Taking the music away${part}: ${Math.round(d * 100)}%${left(d, job.began || began)}` }); }
  });
  return to16k(m.vocals, 44100);
}
const two = (ab) => [ab.getChannelData(0), ab.getChannelData(ab.numberOfChannels > 1 ? 1 : 0)];
/* The voice models work through a song in steps of fixed length. A piece that starts exactly on a step gives exactly what
 * the whole song gives there, except within one window of its own two ends, so pieces overlap by that much and the
 * doubtful ends are dropped. Lengths are in samples at 44.1 kHz and follow separator-worker.js. */
const STEPS = { lrcgen: { step: 195840, window: 261120 }, elysy: { step: 257985, window: 343980 } };
export async function voiceOnly(job, blob, eng) {
  const SR = 44100, { step, window: win } = STEPS[eng.key], ps = inPieces() ? await cut(blob, { size: prefs.pieceMb * PIECE, lead: (2 * win + step) / SR + 0.1, least: (navigator.deviceMemory || 4) >= 4 ? 60 : 25 }) : null;      // very short pieces would be mostly overlap
  let voice = null;
  if (ps && ps.length > 1) {
    const j = new Joiner(SR), t = new Track(ps.reduce((n, p) => n + p.seconds, 0), HZ), at16 = (n) => Math.round(n * HZ / SR);
    for (let i = 0; i < ps.length; i++) {
      let ab; try { ab = await decode(ps[i].blob, SR); } catch { voice = false; break; }
      const ch = two(ab), { from, at } = j.add(ch, ps[i]), zero = at - from;              // where this piece's first sample belongs in the song
      const start = i ? Math.ceil(zero / step) * step : 0;                                  // the first step that begins inside it
      const on = (x) => { if (start >= zero) return x.slice(start - zero); const y = new Float32Array(x.length + zero - start); y.set(x, zero - start); return y; };
      const v = await separate(job, eng, on(ch[0]), on(ch[1]), [i + 1, ps.length]);
      const good = i ? start + win : 0, a = at16(good) - at16(start), fade = Math.min(v.length - a, HZ / 20);
      if (i) { const o = at16(good); t.n = Math.min(t.n, o + fade); t.blend(v.slice(a), o); } else t.put(v, 0);
    }
    if (voice !== false) voice = t.done();
  }
  if (!voice) { const ch = two(await decode(blob, SR)); voice = await separate(job, eng, ch[0].slice(), ch[1].slice()); }
  if (workers.split) { workers.split.terminate(); delete workers.split; freeNative(); }          // free its memory before Whisper starts
  return voice;
}
/** The voice on its own. If the model won't run here, carry on with the whole mix: lyrics matter more than how. */
async function tryVoice(job, blob) {
  for (let go = 0; ; go++) {
    try { return await voiceOnly(job, blob, job.eng); }
    catch (e) {
      if (e instanceof Stopped || job.ctl.signal.aborted || /download|connection|space/i.test(e.message)) throw e;
      console.warn('voice model:', e.message); stopWorkers();
      if (!go && hw.gpu) { noGpu(); job.show({ pct: null, detail: 'The graphics card couldn’t run it. Using the processor instead.' }); continue; }     // in a fresh, empty engine
      job.warn = `${job.eng.name} couldn’t run on this device, so it listened to the whole mix instead. Check the times a little more closely.`; return null;
    }
  }
}
const english = (lang) => !lang || lang === 'en';
async function timeWords(job, doc, audio) {
  const before = doc.state.lyrics ? 'lyrics' : 'heard';
  const res = await R.alignRows(doc.state[before], audio.length / HZ, async (lines) => {
    const n = hw.f16 ? 1 : Math.min(listeners(), lines.length), seen = [], parts = await side(n, (who, index, ready) => ask(who, { type: 'align', audio, lines: lines.filter((_, i) => i % n === index), gpu: hw.f16, gentle: prefs.gentle }, null, job.ctl.signal, (m) => {
      if (m.type === 'download') { if (!index) job.show(fetching('the word timer', m)); }
      else if (m.stage === 'align') ready();
      else if (m.type === 'align-progress') { seen[index] = m.done; const d = seen.reduce((a, x) => a + (x || 0), 0); job.show({ pct: d / lines.length, detail: `Timing every word: line ${Math.min(d, lines.length)} of ${lines.length}` }); }
    }).then((m) => m.lines));
    return lines.map((_, i) => parts[i % n][Math.floor(i / n)]);
  });
  if (res.count) commit(doc, { [before]: res.rows });
  return res.count;
}

/** Use these lyrics for this song. heard words → times. */
export function useLyrics(doc, c) {
  const a = C.alignLyrics(R.heardWords(doc.state.heard), c.lines, c.times && c.times.length === c.lines.length ? c.times : null);
  const found = a.found / Math.max(1, Math.min(a.heard || a.total, a.total));
  commit(doc, { lyrics: R.fitBetween(R.rowsFromAligned(a.lines)), on: 'lyrics', found, match: { label: c.label || `${c.title} by ${c.artist}`, id: c.id || null, lines: c.lines, times: c.times || null } });
  return found;
}
export async function lookUp(doc, query, signal) {
  doc.results = rank(await find(query, signal), R.heardWords(doc.state.heard), doc.length).slice(0, 6);
  const top = doc.results[0];
  if (top && top.fit >= 0.35) {
    useLyrics(doc, top);
    if (!doc.artist) doc.artist = top.artist;
    emit('doc', doc); persist(doc);
    return top;
  }
  emit('doc', doc);
  return null;
}

async function song(job) {
  const began = performance.now(), sig = job.ctl.signal;
  let blob = job.blob, meta = job.meta || nameParts(job.title);
  if (job.url) {
    job.show({ step: 0, pct: null, detail: 'Getting the sound from YouTube' });
    const got = await fetchAudio(job.url, sig, (g, t) => job.show({ pct: t ? g / t : null, detail: t ? `Getting the sound: ${size(g / 1e6)} of ${size(t / 1e6)}` : 'Getting the sound' }));
    blob = got.blob; meta = got.track ? { title: got.track, artist: got.artist } : { ...nameParts(got.title) };
    if (!meta.artist) meta.artist = got.artist.replace(/ - Topic$/, '');
    job.show({ title: meta.title });
  }
  job.show({ step: 0, pct: null, detail: 'Opening the sound' });
  await hwReady;
  const { mix, length } = await track(blob, (p) => job.show(p));
  if (length < 2) throw new Error('That’s too short to have lyrics.');
  const peaks = peaksOf(mix);
  let voice = null;
  if (job.eng) { job.show({ step: 1, pct: null, detail: 'Opening the voice model' }); voice = await tryVoice(job, blob); }
  job.show({ step: job.eng ? 2 : 1, pct: null, detail: 'Opening the listening model' });
  const { words, name } = await listen(job, voice || mix);
  if (sig.aborted) throw new Stopped();
  if (!words.length) throw new Error('No singing was heard in that song.');
  const cues = C.parseSubtitles(C.wordsToSrt(words));
  const doc = makeDoc({ cues, kind: 'word', title: meta.title, artist: meta.artist, length, peaks, audio: blob, vocals: voice, lang: prefs.lang, how: job.eng && voice ? `${job.eng.name} with ${name}` : name });
  addDoc(doc);
  job.doc = doc;
  job.show({ step: job.steps.length - (job.eng ? 2 : 1), pct: null, detail: `Looking for “${meta.title}”`, live: '' });
  try { await lookUp(doc, `${meta.artist} ${meta.title}`.trim(), sig); if (!doc.state.match && meta.artist) await lookUp(doc, meta.title, sig); }
  catch (e) { if (sig.aborted) throw new Stopped(); job.warn = e.message; }
  if (job.eng && english(prefs.lang) && doc.state.lyrics) {
    job.show({ step: job.steps.length - 1, pct: 0, detail: 'Timing every word' });
    try { await timeWords(job, doc, voice || mix); } catch (e) { if (e instanceof Stopped) throw e; console.warn('word timer:', e.message); stopWorkers(); job.warn = 'the word timer couldn’t run on this device, so the times are the ones Whisper heard.'; }
  }
  doc.undo = []; emit('doc', doc);
  if (!job.warn) learnSpeed(job.key, (performance.now() - began) / 1000 - (job.fetched || 0), length);
}
/** Time the words of a song that already has lyrics, against its sound. */
async function timing(job) {
  const doc = job.doc, blob = await loadSound(doc);
  if (!blob) throw new Error('Add the song first.');
  await hwReady;
  let audio = doc.vocals;
  if (!audio && job.eng) { job.show({ step: 0, pct: null, detail: 'Opening the voice model' }); audio = doc.vocals = await tryVoice(job, blob); persist(doc, true); }
  if (!audio) audio = (await track(blob)).mix;
  job.show({ step: job.steps.length - 1, pct: null, detail: 'Opening the word timer' });
  job.count = await timeWords(job, doc, audio);
}

/* ---------- queue ---------- */
let busy = false, lock = null, seq = 0;
function add(job) {
  Object.assign(job, { id: ++seq, state: 'waiting', step: 0, pct: null, detail: '', live: '', ctl: new AbortController(), show(p) { if (job.state !== 'working') return; Object.assign(job, p); emit('job', job); } });
  jobs.push(job); emit('jobs'); next();
  return job;
}
export function addSong({ blob, title, url }) {
  const eng = engineOf(prefs.model);
  return add({ kind: 'song', blob, url, name: title || '', title: title ? nameParts(title).title : 'YouTube song', meta: title ? nameParts(title) : null, eng, key: choice().key,
    steps: [url ? 'Get the sound' : 'Open', ...(eng ? ['Take the music away'] : []), 'Listen', 'Find the lyrics', ...(eng ? ['Time every word'] : [])] });
}
export function timeDoc(doc) {
  if (jobs.some((j) => j.doc === doc)) { say('This song is already being timed.'); return; }
  const eng = doc.vocals ? null : engineOf(prefs.model) || (hw.gpu ? engineOf('lrcgen') : null);
  add({ kind: 'time', doc, title: doc.title, eng, key: 'time', steps: [...(eng ? ['Take the music away'] : []), 'Time every word'] });
}
export function cancel(job) {
  job.ctl.abort();
  const i = jobs.indexOf(job);
  if (job.state === 'waiting' && i >= 0) { jobs.splice(i, 1); emit('jobs'); }
}
async function next() {
  if (busy) return;
  const job = jobs.find((j) => j.state === 'waiting');
  if (!job) { clearTimeout(idle); idle = setTimeout(stopWorkers, 12000); return; }
  busy = true; job.state = 'working'; emit('jobs'); stayAwake(true); if (job.kind === 'song') trying.start(job, inPieces() ? prefs.pieceMb : 0);
  try {
    await (job.kind === 'song' ? song(job) : timing(job));
    job.state = 'done';
  } catch (e) {
    job.state = job.ctl.signal.aborted ? 'stopped' : 'failed'; job.error = plainly(e); if (job.state === 'failed') console.warn('song failed:', e.message);
    stopWorkers();
  }
  if (job.kind === 'song') trying.stop();
  jobs.splice(jobs.indexOf(job), 1); busy = false; if (!jobs.length) stayAwake(false);      // the phone only allows starting this while the app is open, so keep it between songs
  emit('jobs'); emit('finished', job);
  next();
}
async function stayAwake(yes) {                 // phones would otherwise sleep and pause the work
  try {
    if (app && app.keepAwake) app.keepAwake(yes);
    if (yes && navigator.wakeLock) lock = await navigator.wakeLock.request('screen');
    else if (lock) { await lock.release(); lock = null; }
  } catch { /* not allowed right now */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && busy) stayAwake(true); });
addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
export const working = () => jobs.find((j) => j.state === 'working') || null;
