/* What this device can do, and which listening model suits it. */
import { $, esc, size, openDialog, emit, on, app, say } from './base.js';
import { prefs, setPref } from './prefs.js';
import { fileName, openDir as dir } from '../workers/models.js';

const ua = navigator.userAgent, uad = navigator.userAgentData;
export const os = app ? 'android' : /android/i.test(ua) ? 'android' : /iphone|ipad|ipod/i.test(ua) || (/mac/i.test(ua) && navigator.maxTouchPoints > 2) ? 'ios' : /win/i.test((uad && uad.platform) || ua) ? 'windows' : /mac/i.test(ua) ? 'mac' : 'linux';
export const phone = os === 'android' || os === 'ios';
export const hw = { gpu: false, f16: false, checked: false, cores: navigator.hardwareConcurrency || 4 };
export const hwReady = (async () => {
  try {
    const a = navigator.gpu && await Promise.race([navigator.gpu.requestAdapter(), new Promise((r) => setTimeout(r, 4000))]);
    // A software "graphics card" is slower than the plain processor path.
    if (a && !(a.info && a.info.isFallbackAdapter) && !/swiftshader|llvmpipe|lavapipe/i.test(a.info ? `${a.info.description} ${a.info.architecture} ${a.info.device}` : '')) { hw.gpu = true; hw.f16 = a.features.has('shader-f16'); }
  } catch { /* no WebGPU */ }
  hw.checked = true; emit('hw');
})();
/** Work on songs in 1 MB pieces? The user's choice, otherwise wherever memory tends to run out. */
export const inPieces = () => (prefs.pieces === 'auto' ? phone || prefs.overflowed || navigator.deviceMemory <= 2 : prefs.pieces === 'on');
/** The graphics card failed mid-song: use the processor from here on. */
export function noGpu() { hw.gpu = hw.f16 = false; emit('hw'); }

// Words-only models, then the two that isolate the singing first. mb: download for processor / 16-bit card / other card.
export const MODELS = [
  { key: 'tiny', name: 'Tiny', says: 'Quickest. Misses words in busy songs.', repo: 'whisper-tiny', en: true, mb: { cpu: 41, g16: 62, g32: 120 } },
  { key: 'base', name: 'Base', says: 'Quick, and decent on clear singing.', repo: 'whisper-base', en: true, mb: { cpu: 77, g16: 110, g32: 206 } },
  { key: 'small', name: 'Small', says: 'Hears much more, still fairly quick.', repo: 'whisper-small', en: true, mb: { cpu: 249, g16: 322, g32: 586 } },
  { key: 'medium', name: 'Medium', says: 'Accurate but slow.', repo: 'whisper-medium', en: true, gpu: true, mb: { g16: 517, g32: 680 } },
  { key: 'turbo', name: 'Large v3 Turbo', says: 'Hears the most words.', repo: 'whisper-large-v3-turbo', gpu: true, mb: { g16: 564, g32: 760 } },
];
export const ENGINES = [
  { key: 'lrcgen', name: 'LRCGen', sep: 'UVR MDX-Net', sepMb: 67, says: 'Takes the music away first, then times every real lyric word on the voice alone.' },
  { key: 'elysy', name: 'ELYSY', sep: 'Demucs v4', sepMb: 166, says: 'The same, with a stronger way of taking the music away.' },
];
const ALIGN_ID = 'Xenova/wav2vec2-base-960h';
const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', q4f16: '_q4f16' };
const hf = (id, f) => `https://huggingface.co/${id}/resolve/main/onnx/${f}.onnx`;
export const alignMb = () => (hw.f16 ? 189 : 95);

/** How many listeners can work side by side. Where the browser lets one model use every core (or there's a graphics
 *  card), that's one; elsewhere, such as inside the Android app, each gets a core of its own. */
export function listeners(mb = 100) {
  if (hw.gpu || self.crossOriginIsolated) return 1;
  const mem = navigator.deviceMemory || 4, room = mem >= 8 ? 4 : mem >= 4 ? 2 : 1;
  return Math.max(1, Math.min(room, mb > 200 ? 2 : 4, Math.floor(hw.cores / (prefs.gentle ? 4 : 2))));
}
export const bestModel = () => (phone ? (hw.gpu || listeners() >= 3 ? 'base' : 'tiny') : hw.f16 ? 'turbo' : hw.gpu ? 'small' : 'base');
export const engineOf = (key) => ENGINES.find((e) => e.key === key) || null;
export function plan(key, lang) {
  let m = MODELS.find((x) => x.key === key) || MODELS.find((x) => x.key === bestModel());
  if (m.gpu && !hw.gpu) m = MODELS[1];
  const e = !hw.gpu ? 'cpu' : hw.f16 ? 'g16' : 'g32';
  const dtype = e === 'cpu' ? { encoder_model: 'q8', decoder_model_merged: 'q8' }
    : e === 'g16' ? { encoder_model: m.gpu ? 'q4f16' : 'fp16', decoder_model_merged: 'q4f16' } : { encoder_model: m.gpu ? 'q4' : 'fp32', decoder_model_merged: 'q4' };
  const id = `onnx-community/${m.repo}${lang === 'en' && m.en ? '.en' : ''}_timestamped`;
  return { model: m, id, device: hw.gpu ? 'webgpu' : 'wasm', dtype, mb: m.mb[e], files: Object.entries(dtype).map(([n, t]) => hf(id, n + SUFFIX[t])) };
}
/** What the chosen setting really means on this device right now. */
export function choice(key = prefs.model) {
  const e = engineOf(key), p = plan(e || key === 'auto' ? bestModel() : key, prefs.lang);
  const sepFile = e && (e.key === 'elysy' ? 'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals_fp16weights.onnx' : 'https://huggingface.co/LeeAeron/uvr_mdx-net/resolve/main/UVR-MDX-NET-Inst_HQ_3.onnx');
  return { engine: e, plan: p, name: e ? e.name : p.model.name, key: e ? e.key : p.model.key, mb: p.mb + (e ? e.sepMb + alignMb() : 0), files: p.files.concat(e ? [sepFile, hf(ALIGN_ID, 'model' + (hw.f16 ? '_fp16' : '_quantized'))] : []) };
}

/* ---------- what's already on this device ---------- */
export async function onDisk(files) {
  const d = await dir(); if (!d) return false;
  try { await Promise.all(files.map((u) => d.getFileHandle(fileName(u) + '.ok'))); return true; } catch { return false; }
}
async function usage() {
  const d = await dir(); if (!d) return { mb: 0 };
  let n = 0;
  for await (const h of d.values()) if (h.kind === 'file') n += (await h.getFile()).size;
  return { mb: n / 1e6 };
}
async function clearModels() {
  if (app && app.engineKey) fetch('/engine/clear', { method: 'POST', headers: { 'X-Key': app.engineKey() } }).catch(() => {});
  try { await (await navigator.storage.getDirectory()).removeEntry('models', { recursive: true }); } catch { /* nothing there */ }
}

const LANGS = { en: 'English', auto: 'Not sure', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', no: 'Norwegian', da: 'Danish', fi: 'Finnish', pl: 'Polish', cs: 'Czech', ro: 'Romanian', hu: 'Hungarian', el: 'Greek', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', he: 'Hebrew', fa: 'Persian', hi: 'Hindi', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', id: 'Indonesian', ms: 'Malay', vi: 'Vietnamese', th: 'Thai', tl: 'Tagalog', ja: 'Japanese', ko: 'Korean', zh: 'Chinese' };

function speed(key) {
  const s = prefs.speeds[key + (hw.gpu ? 'g' : 'c')];
  if (!s) return '';
  const sec = s * 210;
  return sec < 75 ? `about ${Math.max(5, Math.round(sec / 5) * 5)} s a song here` : `about ${Math.round(sec / 60)} min a song here`;
}
export function learnSpeed(key, seconds, songSeconds) {
  if (songSeconds < 30) return;
  const k = key + (hw.gpu ? 'g' : 'c'), now = seconds / songSeconds, was = prefs.speeds[k];
  setPref('speeds', { ...prefs.speeds, [k]: was ? was * .5 + now * .5 : now });
}

let asked = 0;
export async function showUsing() {
  const me = ++asked, c = choice(), write = (have) => { if (me !== asked) return; const took = speed(c.key);
  $('usingText').textContent = c.name;
  $('usingNote').textContent = have ? (took ? `Takes ${took}.` : 'Ready to go on this device.') : `The first song needs a ${size(c.mb)} download. After that it stays on this device.`; };
  const slow = setTimeout(() => write(false), 400), have = await onDisk(c.files);
  clearTimeout(slow); write(have);
}

async function showModels() {
  const cur = prefs.model, best = bestModel(), disk = await usage();
  const card = async (key, name, says, mb, files, off) => {
    const have = !off && await onDisk(files);
    return `<label class="choice"><input type="radio" name="model" value="${key}"${cur === key ? ' checked' : ''}${off ? ' disabled' : ''}><b>${esc(name)}</b><span class="tagline">${off ? '' : have ? 'On this device' : size(mb)}</span><small>${esc(off || says)}${!off && speed(key) ? ` Takes ${speed(key)}.` : ''}</small></label>`;
  };
  const auto = plan(best, prefs.lang), heavy = app ? ' Runs on the phone’s own engine. Needs up to 2 GB of free memory and takes a few minutes.' : phone ? ' Needs up to 2 GB of free memory, and in a phone’s browser can take 10 minutes or more.' : '';
  const engines = await Promise.all(ENGINES.map((e) => {
    const c = choice(e.key);
    return card(e.key, e.name, e.says + (prefs.lang !== 'en' ? ' Word times by voice work for English only.' : '') + heavy, c.mb, c.files, '');
  }));
  const plain = await Promise.all(MODELS.map((m) => { const p = plan(m.key, prefs.lang); return card(m.key, m.name, m.says, p.mb, p.files, m.gpu && !hw.gpu ? 'Needs a graphics card this browser can use.' : ''); }));
  $('models').innerHTML = `<div class="choices">${await card('auto', `Best for this device`, `Picks ${auto.model.name} here. ${auto.model.says}`, auto.mb, auto.files)}</div>` +
    `<div class="group"><h3>Best timing: voice on its own</h3><div class="choices two">${engines.join('')}</div></div><div class="group"><h3>Listen to the whole mix</h3><div class="choices two">${plain.join('')}</div></div>` +
    (disk.mb > 1 ? `<div class="row2"><p class="note" style="flex:1">Models are using ${size(disk.mb)} on this device.</p><button class="btn" id="clearModels">Delete them</button></div>` : '');
  const clr = $('clearModels');
  if (clr) clr.onclick = async () => { await clearModels(); say('Models deleted. They download again when you need them.'); showModels(); showUsing(); };
  const lanes = listeners(), threads = self.crossOriginIsolated ? `${hw.cores} processor cores` : lanes > 1 ? `${lanes} processor cores` : 'one processor core';
  $('deviceNote').innerHTML = hw.gpu ? 'Using your graphics card (WebGPU).'
    : os === 'linux' ? `Your browser isn’t offering its graphics card, so this uses ${threads}. To turn it on in Chrome or Chromium on Linux, open <code>chrome://flags/#enable-unsafe-webgpu</code> and <code>chrome://flags/#enable-vulkan</code>, set both to Enabled and restart it.`
      : app ? `Listening uses ${threads}, and LRCGen and ELYSY run on the phone’s own engine with every fast core. Chrome on this phone may also be able to use the graphics chip. <button class="text-btn" id="inChrome">Open in Chrome</button>`
        : `Your browser isn’t offering a graphics card, so this uses ${threads}. ${os === 'ios' ? 'iOS 26 and newer is much faster.' : 'An up-to-date Chrome or Edge is usually much faster.'}`;
  if ($('inChrome')) $('inChrome').onclick = () => app.openInBrowser();
}

export function initDevice() {
  $('lang').innerHTML = Object.entries(LANGS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
  const showLang = () => { $('langName').textContent = LANGS[prefs.lang] || 'English'; };
  $('lang').value = LANGS[prefs.lang] ? prefs.lang : 'en'; showLang();
  $('lang').onchange = (e) => { setPref('lang', e.target.value); showLang(); };
  $('openModels').onclick = async () => { await hwReady; await showModels(); openDialog('dModels'); };
  $('models').onchange = (e) => { if (e.target.name === 'model') { setPref('model', e.target.value); showModels(); } };
  on('pref', (k) => { if (k === 'model' || k === 'lang' || k === 'speeds') showUsing(); });
  on('hw', showUsing);
  hwReady.then(showUsing);                 // without WebGPU the answer is already in before anyone listens
  setTimeout(() => { if (!hw.checked) showUsing(); }, 900);          // some browsers take seconds to answer about the graphics card
}
