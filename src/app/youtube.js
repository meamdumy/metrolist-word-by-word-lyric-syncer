/* YouTube's sound comes through a small helper on the same device (browsers aren't allowed to fetch it).
 * In the Android app the helper is built in. */
import { app, esc, icon } from './base.js';
import { os } from './device.js';

const meta = document.querySelector('meta[name="wlf-helper"]');
export const onHelper = !!meta || (location.port === '47823' && /^(127\.0\.0\.1|localhost)$/.test(location.hostname));
const HOST = onHelper ? location.origin : 'http://127.0.0.1:47823';

/** The YouTube link inside some text (a shared message often has more around it). */
export function linkIn(text) {
  for (const m of String(text).match(/https?:\/\/[^\s<>"]+|(?:www\.|m\.|music\.)?youtu(?:\.be|be\.com)\/[^\s<>"]+/gi) || []) {
    try {
      const u = new URL(/^http/i.test(m) ? m : 'https://' + m), h = u.hostname.replace(/^(www|m)\./, '');
      if (h === 'youtu.be' && u.pathname.length > 1) return u.href;
      if ((h === 'youtube.com' || h === 'music.youtube.com') && (u.searchParams.get('v') || /^\/(shorts|live|embed)\//.test(u.pathname))) return u.href;
    } catch { /* not a link */ }
  }
  return null;
}
export async function helperReady() {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), onHelper ? 6000 : 2500);
  try { const j = await (await fetch(HOST + '/status', { signal: ctl.signal, cache: 'no-store' })).json(); return j.helper === 'whisper-lyric-fetcher' && (j.version || '1'); }
  catch { return false; } finally { clearTimeout(t); }
}
export async function fetchAudio(url, signal, onBytes) {
  let r;
  for (let go = 0; ; go++) {
  try { r = await fetch(`${HOST}/audio?url=${encodeURIComponent(url)}`, { signal }); }
  catch (e) { if (signal.aborted) throw e; throw new Error(app ? 'The app couldn’t reach YouTube. Check your connection.' : 'The YouTube helper stopped. Start it again.'); }
  if (r.ok) break;
  const said = (await r.json().catch(() => ({}))).error || `YouTube didn’t give the sound (error ${r.status}).`;
  if (!/403|Forbidden/.test(said)) throw new Error(said);              // helper 3 retries refusals itself; older ones don't
  if (go >= 3) throw new Error('YouTube keeps refusing this download. Try again in a minute, or get the newest helper under Help.');
  await new Promise((ok) => setTimeout(ok, 1200));
  }
  const head = (h) => { try { return decodeURIComponent(r.headers.get(h) || ''); } catch { return ''; } };
  const total = +r.headers.get('Content-Length') || 0, type = r.headers.get('Content-Type') || 'audio/mp4', parts = [], rd = r.body.getReader();
  let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onBytes(got, total); }
  if (total && got < total) throw new Error('The sound stopped arriving partway. Try again.');
  return { blob: new Blob(parts, { type }), title: head('X-Title'), track: head('X-Track'), artist: head('X-Artist') };
}

const cmd = (c) => `<div class="cmd"><code>${esc(c)}</code><button class="icon" data-copy="${esc(c)}" aria-label="Copy command">${icon('copy')}</button></div>`;
const file = `<a href="helper/youtube_audio_helper.py" download>youtube_audio_helper.py</a>`;
const APK = 'https://github.com/meamdumy/metrolist-word-by-word-lyric-syncer/releases/latest/download/whisper-lyric-fetcher.apk';
/** What to do about YouTube on this very device. */
export function guide(missed) {
  if (app) return '';
  const run = os === 'windows' ? 'python youtube_audio_helper.py' : 'python3 youtube_audio_helper.py';
  const title = missed ? 'YouTube links need one small extra' : 'YouTube links';
  if (os === 'android') return `<div class="guide"><h3>${title}</h3><p class="note">Browsers on phones can’t fetch YouTube’s sound. The Android app can, and it’s the same thing otherwise.</p><p><a class="btn main" style="text-decoration:none" href="${APK}">${icon('save')}Get the Android app</a></p><p class="note">Or save the song on this phone and open it here.</p></div>`;
  if (os === 'ios') return `<div class="guide"><h3>${title}</h3><p class="note">iPhones and iPads don’t let a web page fetch YouTube’s sound. Save the song to Files and open it here, or type its artist and title above to get its lyrics straight away.</p></div>`;
  const get = os === 'windows' ? `Install <a href="https://www.python.org/downloads/" target="_blank" rel="noopener">Python</a> if you don’t have it.` : os === 'mac' ? `Python comes with Apple’s command line tools: run <code>xcode-select --install</code> if asked.` : `Python 3 is already on most Linux systems. On Ubuntu, Debian or Mint, also run:${cmd('sudo apt install python3-venv')}`;
  return `<div class="guide"><h3>${title}</h3><p class="note">Browsers can’t fetch YouTube’s sound, so a small helper does it on this computer. Set it up once.</p>
    <ol class="do"><li><span>${get}</span></li><li><span>Download ${file}.</span></li><li><span>In the folder you saved it to, run this. It sets itself up the first time, then opens this page again with YouTube working.</span>${cmd(run)}</li></ol>
    ${onHelper ? '' : `<p class="note">Already running? <a href="http://127.0.0.1:47823/">Open this page from the helper</a>.</p>`}</div>`;
}
