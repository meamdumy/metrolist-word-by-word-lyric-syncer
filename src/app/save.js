/* Getting the lyrics out: copy, save, share. */
import { write, FORMATS } from '../rows.js';
import { $, esc, segment, openDialog, say, copyText, app, touch, plural, on } from './base.js';
import { prefs, setPref } from './prefs.js';
import { docs, rowsOf, lengthOf } from './store.js';

let doc = null;
const info = (d) => ({ title: d.title, artist: d.artist, length: Math.round(lengthOf(d)) });
export const textOf = (d, f = prefs.format) => write(f, rowsOf(d), prefs, d.state.offset, info(d));
function nameOf(d, f = prefs.format) {
  const F = FORMATS[f], clean = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ');
  const stem = prefs.fileName.replace(/\{title\}/gi, clean(d.title)).replace(/\{artist\}/gi, clean(d.artist)).replace(/^[\s-]+|[\s-]+$/g, '').replace(/\s+/g, ' ') || clean(d.title) || 'Lyrics';
  return clean(stem) + (F.tag ? ` (${F.tag})` : '') + '.' + (f === 'words' || f === 'lines' ? prefs.lrcExt : F.ext);
}
/** The main way out: word-timed lyrics, exactly as Metrolist's editor takes them. */
export async function copyDoc(d) {
  const rows = rowsOf(d), timed = d.timedAnyway || !rows.length || rows.some((r) => r.src !== 'guess' || r.ok);
  if (!timed) { say('These lyrics have no times yet, so Metrolist couldn’t follow the song with them.', { act: 'Copy anyway', do: () => { d.timedAnyway = true; copyDoc(d); } }); return; }
  if (!(await copyText(textOf(d, 'words'), ''))) return;
  const how = 'Copied. In Metrolist, open the song’s lyrics, then ⋯, Edit, and paste.';
  if (prefs.knowsPaste) say('Copied for Metrolist'); else say(how, { act: 'Got it', stay: true, do: () => setPref('knowsPaste', true) });
}
async function saveDoc(d) {
  const name = nameOf(d), text = textOf(d);
  if (app) { if (app.save(name, text)) say(`Saved to Downloads: ${name}`); else say('The file couldn’t be saved. Use Share instead.'); return; }
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], { type: /\.txt$/.test(name) ? 'text/plain;charset=utf-8' : 'application/octet-stream' }));
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  say(`Saved ${name}`);
}
const fileFor = (d) => new File([textOf(d)], nameOf(d).replace(/\.(lrc|ass|ttml)$/, '$&.txt'), { type: 'text/plain' });      // phones only share types they know
function canShare() { if (app) return true; try { return touch && navigator.canShare && navigator.canShare({ files: [fileFor(doc)] }); } catch { return false; } }
async function share() {
  if (app) { app.share(nameOf(doc), textOf(doc)); return; }
  try { await navigator.share({ files: [fileFor(doc)], title: doc.title }); } catch (e) { if (e.name !== 'AbortError') say('Sharing didn’t work here. Use Save instead.'); }
}

export function openSave(d) { doc = d; show(); openDialog('dSave'); }
let showExt, showPrec;
function show() {
  if (!doc) return;
  const all = textOf(doc), lrc = prefs.format === 'words' || prefs.format === 'lines';
  $('saveEg').textContent = all.length > 1800 ? all.slice(0, 1800).replace(/\n[^\n]*$/, '\n…') : all;
  $('formats').querySelectorAll('input').forEach((i) => { i.checked = i.value === prefs.format; });
  if (document.activeElement !== $('fileName')) $('fileName').value = prefs.fileName;
  $('lrcOpts').hidden = !lrc; showExt(prefs.lrcExt); showPrec(prefs.precision); $('tags').checked = prefs.tags;
  $('saveAs').textContent = nameOf(doc); $('shareFile').hidden = !canShare();
  const n = docs.filter((x) => !x.sample).length; $('saveAll').hidden = n < 2; $('saveAll').textContent = `Save all ${n} songs`;
}
export function initSave() {
  $('formats').innerHTML = Object.entries(FORMATS).map(([k, f]) => `<label class="choice"><input type="radio" name="format" value="${k}"><b>${esc(f.name)}</b><span class="tagline">.${f.ext}</span><small>${esc(f.note)}</small></label>`).join('');
  $('formats').onchange = (e) => { setPref('format', e.target.value); show(); };
  showExt = segment($('lrcExt'), 'v', (v) => { setPref('lrcExt', v); show(); });
  showPrec = segment($('precision'), 'v', (v) => { setPref('precision', +v); show(); });
  $('tags').onchange = (e) => { setPref('tags', e.target.checked); show(); };
  $('fileName').oninput = (e) => { setPref('fileName', e.target.value.trim() || '{title}'); show(); };
  $('copyFmt').onclick = () => copyText(textOf(doc), `Copied ${plural(rowsOf(doc).length, 'line')}`);
  $('saveFile').onclick = () => saveDoc(doc);
  $('shareFile').onclick = share;
  $('saveAll').onclick = async () => { for (const d of docs.filter((x) => !x.sample)) { await saveDoc(d); await new Promise((r) => setTimeout(r, 400)); } say('Saved every song'); };
  on('doc', (d) => { if (d === doc && $('dSave').open) show(); });
}
