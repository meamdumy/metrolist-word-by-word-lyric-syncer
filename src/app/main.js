/* Ties the page together: home, the open song, its settings, and everything that can arrive from outside. */
import * as C from '../core.js';
import * as R from '../rows.js';
import { $, esc, icon, plural, clock, on, emit, say, segment, openDialog, closeDialogs, app, touch, narrow } from './base.js';
import { prefs, setPref, applyLook, initLook } from './prefs.js';
import { docs, restore, addDoc, removeDoc, makeDoc, commit, undo, redo, persist, rowsOf, tokensOf, trying } from './store.js';
import { initDevice, hw, hwReady, showUsing, phone, os, choice, onDisk, inPieces } from './device.js';
import { jobs, addSong, timeDoc, cancel, useLyrics, lookUp, working } from './work.js';
import { find, rankByName, rank, nameParts } from './lyrics.js';
import { linkIn, helperReady, guide, onHelper } from './youtube.js';
import { sampleDoc, demoRows } from './sample.js';
import * as P from './player.js';
import * as Sheet from './sheet.js';
import { initSave, openSave, copyDoc, textOf } from './save.js';

let doc = null, view = 'sheet', sample = null;

/* ---------- moving between home and a song ---------- */
function go(id) { const h = id ? '#' + id : ''; if (location.hash === h || (!h && !location.hash)) route(); else if (id) location.hash = h; else { history.pushState(null, '', location.pathname + location.search); route(); } }
function route() {
  const id = location.hash.slice(1), d = id === 'sample' ? (sample = sample || sampleDoc()) : docs.find((x) => x.id === id) || null;
  closeDialogs(); adjust(false);
  if (d === doc && !$('song').hidden === !!d) return;
  doc = d;
  $('home').hidden = !!d; $('song').hidden = !d; document.body.classList.toggle('at-home', !d);
  Sheet.openSheet(d); P.open(d); emit('open', d);
  document.title = d ? `${d.title} · Whisper Lyric Fetcher` : 'Whisper Lyric Fetcher';
  if (d) { view = 'sheet'; showSong(); scrollTo(0, 0); } else { showLibrary(); showUsing(); }
  demo(!d);
}
addEventListener('hashchange', route); addEventListener('popstate', route);

/* ---------- home ---------- */
let demoRaf = 0;
function demo(run) {
  cancelAnimationFrame(demoRaf); if (!run) return;
  const box = $('demo'), rows = demoRows().slice(0, 5);
  if (!box.firstChild) box.innerHTML = rows.map((r) => `<p><time>${clock(R.startOf(r))}.${String(Math.round(R.startOf(r) % 1 * 100)).padStart(2, '0')}</time><span>${R.displayWords(r.w, { capitalize: true, trimPunct: true }).map((w) => `<span class="w">${esc(w)}</span>`).join(' ')}</span></p>`).join('');
  const ps = [...box.children], ws = ps.map((p) => [...p.querySelectorAll('.w')]), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Runs while it's being looked at, and rests after three times through.
  if (!box._watch) { box._watch = new IntersectionObserver(([e]) => { box._seen = e.isIntersecting; }); box._watch.observe(box); } box._seen = true;
  const t0 = performance.now(), total = R.endOf(rows[rows.length - 1]) + 2.5; let lastPaint = 0;
  const paint = (t) => rows.forEach((r, i) => {
    const on = t >= R.startOf(r) - .1 && (!rows[i + 1] || t < R.startOf(rows[i + 1]) - .1);
    ps[i].className = on ? 'now' : t > R.startOf(r) ? 'done' : '';
    if (on || ps[i]._on) r.w.forEach((w, k) => ws[i][k].style.setProperty('--p', !on ? 0 : Math.max(0, Math.min(100, (t - w.s) / (w.e - w.s) * 100)).toFixed(0)));
    ps[i]._on = on;
  });
  if (still) { paint(5.9); return; }
  const tick = (n) => { const t = (n - t0) / 1000; if (t > total * 3) { paint(5.9); return; } demoRaf = requestAnimationFrame(tick); if (n - lastPaint < 33 || document.hidden || !box._seen) return; lastPaint = n; paint(t % total); };
  tick(t0);
}
function showLibrary() {
  $('libraryBox').hidden = !docs.length; $('steps').hidden = docs.length > 2;
  $('library').innerHTML = docs.map((d) => {
    const n = rowsOf(d).length, c = R.problems(rowsOf(d)).length;
    return `<li class="song-card"><button data-open="${d.id}"><strong>${esc(d.title)}</strong><small>${d.artist ? esc(d.artist) + ' · ' : ''}${plural(n, 'line')}${c ? ` · <span class="warnish">${c} to check</span>` : ''}</small></button><button class="icon" data-del="${d.id}" aria-label="Remove ${esc(d.title)}" title="Remove">${icon('x')}</button></li>`;
  }).join('');
}
$('library').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.open) go(b.dataset.open); else if (b.dataset.del) removeDoc(docs.find((d) => d.id === b.dataset.del)); };

function jobCard(j) {
  const c = document.createElement('article'); c.className = 'card job' + (j.state === 'waiting' ? ' waiting' : ''); c._job = j;
  c.innerHTML = `<header><h2></h2><button class="btn">${j.state === 'waiting' ? 'Remove' : 'Stop'}</button></header>` + (j.state === 'waiting' ? '' : `<ol class="steps">${j.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><div class="meter" role="progressbar" aria-label="Progress"><i></i></div><p class="note"></p><p class="live" aria-hidden="true"></p>`);
  c.querySelector('button').onclick = () => cancel(j);
  return c;
}
function showJobs() { $('jobs').replaceChildren(...jobs.map(jobCard)); $('jobs').hidden = !jobs.length; const j = working(); if (j) showJob(j); pill(); }
function showJob(j) {
  const c = [...$('jobs').children].find((x) => x._job === j); pill(); if (!c) return;
  c.querySelector('h2').textContent = j.title; const li = c.querySelectorAll('.steps li'); if (!li.length) return;
  li.forEach((x, i) => { x.className = i < j.step ? 'ok' : i === j.step ? 'now' : ''; });
  const m = c.querySelector('.meter'); m.classList.toggle('busy', j.pct == null); m.style.setProperty('--p', j.pct ?? 0);
  if (j.pct == null) m.removeAttribute('aria-valuenow'); else m.setAttribute('aria-valuenow', Math.round(j.pct * 100));
  c.querySelector('.note').textContent = j.detail; c.querySelector('.live').textContent = j.live; c.querySelector('.live').hidden = !j.steps.includes('Listen');
}
function pill() {
  const j = working(); $('jobPill').hidden = !j; if (!j) { if (/^\d+%/.test(document.title)) document.title = doc ? `${doc.title} · Whisper Lyric Fetcher` : 'Whisper Lyric Fetcher'; return; }
  const all = Math.round(((j.step + (j.pct || 0)) / j.steps.length) * 100), ring = $('jobPill').firstElementChild;
  ring.style.setProperty('--p', all); $('jobPillText').textContent = `${all}% ${j.title}`;
  if (app && app.progress && document.title !== `${all}% ${j.title}`) app.progress(`${all}% ${j.title}`);
  document.title = `${all}% ${j.title}`;
}
on('jobs', showJobs); on('job', showJob); on('docs', () => { if (!doc) showLibrary(); });
on('finished', (j) => {
  if (j.state === 'stopped') { say('Stopped'); return; }
  if (j.state === 'failed') { say(j.error || 'Something went wrong with that song.', { stay: true }); return; }
  if (j.kind === 'time') { say(j.count ? `${plural(j.count, 'line')} timed word by word` : 'The words couldn’t be found in the sound, so nothing was changed.', j.count ? { act: 'Undo', do: () => undo(j.doc) } : {}); return; }
  const note = j.warn ? `${j.title} is ready, but ${j.warn}` : j.doc.state.match ? `${j.title} is ready` : `${j.title} is ready. Its lyrics weren’t found, so these are the words as heard.`;
  if (!doc && prefs.autoOpen && !document.querySelector('dialog[open]')) { go(j.doc.id); say(note, { stay: !!j.warn }); } else say(note, { act: 'Open', stay: !!j.warn, do: () => go(j.doc.id) });
  if (document.hidden && app && app.tell) app.tell(j.title, 'The lyrics are ready');
});
$('jobPill').onclick = () => { go(''); $('jobs').scrollIntoView({ block: 'center' }); };
$('goHome').onclick = $('back').onclick = () => go('');
$('sample').onclick = () => go('sample');

/* ---------- things coming in ---------- */
const SOUND = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|webm|mp4|m4v|mov|mkv|wma|aiff?)$/i;
const isSound = (f) => /^(audio|video)\//.test(f.type || '') || SOUND.test(f.name);
let agreed = false;
/** On mobile data, ask once before a big download. */
async function okToFetch() {
  const c = navigator.connection; if (agreed || !c || !(c.saveData || c.type === 'cellular')) return true;
  const ch = choice(); if (await onDisk(ch.files)) return true;
  agreed = confirm(`You’re on mobile data. Listening needs a ${Math.round(ch.mb)} MB download, once. Get it now?`); return agreed;
}
async function takeFiles(list) {
  const files = [...list]; if (!files.length) return;
  const sounds = files.filter(isSound), texts = files.filter((f) => !isSound(f)), bad = [];
  let opened = null;
  for (const f of texts) {
    const text = C.decodeBytes(await f.arrayBuffer()), d = fromText(text, f.name);
    if (d) { addDoc(d); opened = opened || d; } else bad.push(f.name);
  }
  if (bad.length) say(`${bad.join(', ')} has no lyrics or times in it.`);
  if (opened && texts.length === 1) go(opened.id); else if (opened) { go(''); say(`Opened ${plural(texts.length - bad.length, 'file')}`); }
  if (sounds.length) {
    await hwReady; if (!(await okToFetch())) return;
    closeDialogs(); if (doc) go('');
    sounds.forEach((f) => addSong({ blob: f, title: f.name }));
    requestAnimationFrame(() => $('jobs').scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
}
/** Subtitles, timed lyrics or bare lyrics → a song. */
function fromText(text, name) {
  const parts = nameParts(name), cues = C.parseSubtitles(text);
  const tag = (t) => (new RegExp(`^\\s*\\[${t}:\\s*([^\\]]+)\\]`, 'im').exec(text) || [])[1];
  const title = (tag('ti') || parts.title).trim(), artist = (tag('ar') || parts.artist).trim();
  if (cues.length) return makeDoc({ cues, title, artist });
  const lines = C.parseLyrics(text.replace(/^\s*\[[a-z]+:[^\]]*\]\s*$/gim, ''));
  return lines.length && lines.length < 2000 && !/\u0000/.test(text) ? makeDoc({ cues: [], kind: 'cue', rows: R.rowsFromPlain(lines), title, artist }) : null;
}
async function takeLink(url) {
  $('guide').innerHTML = '<p class="note">Checking…</p>';
  const helper = await helperReady();
  if (!helper) { $('guide').innerHTML = `<div class="card">${guide(true) || '<p class="note">The app’s YouTube part isn’t answering. Close the app and open it again.</p>'}</div>`; $('guide').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
  $('guide').textContent = '';
  await hwReady; if (!(await okToFetch())) return;
  addSong({ url }); if (parseInt(helper, 10) < 3) say('A newer YouTube helper is out. It sets itself up and retries when YouTube refuses.', { act: 'Show me', do: openHelp });
  $('intakeText').value = ''; $('intakeText').blur();
  requestAnimationFrame(() => $('jobs').scrollIntoView({ block: 'center', behavior: 'smooth' }));
}
let searching = null;
async function takeName(q) {
  if (searching) searching.abort(); const ctl = searching = new AbortController();
  $('guide').innerHTML = `<p class="note">Looking for “${esc(q)}”…</p>`;
  try {
    const list = rankByName(await find(q, ctl.signal), q).slice(0, 12); if (ctl.signal.aborted) return;
    $('guide').textContent = '';
    if (!list.length) { $('guide').innerHTML = `<p class="note bad">LRCLIB has no lyrics for “${esc(q)}”. Check the spelling, or open the song itself.</p>`; return; }
    $('pickNote').textContent = 'These come with line times. Add the song afterwards to time every word.';
    results($('pickList'), list, null, (c) => {
      const d = makeDoc({ cues: c.times ? c.lines.map((text, i) => ({ text, start: c.times[i], end: Math.min(c.times[i + 1] ?? Infinity, c.times[i] + Math.max(1.2, text.split(/\s+/).length * .42)), lineStart: true })) : [], kind: 'cue', rows: c.times ? undefined : R.rowsFromPlain(c.lines), title: c.title, artist: c.artist, length: c.length });
      $('intakeText').value = ''; addDoc(d); go(d.id);
      if (!c.times) say('These lyrics have no times yet. Add the song, then tap them in under Adjust, Timing.', { stay: true });
    });
    openDialog('dPick');
  } catch (e) { if (!ctl.signal.aborted) $('guide').innerHTML = `<p class="note bad">${esc(e.message)}</p>`; }
}
function results(ul, list, currentId, pick) {
  ul.innerHTML = list.map((c, i) => `<li><button data-i="${i}" aria-current="${c.id === currentId}"><b>${esc(c.title)}</b><small>${esc(c.artist)}${c.length ? ' · ' + clock(c.length) : ''}${c.times ? '' : ' · no times'}</small>${c.fit != null ? `<span class="fit">${Math.round(c.fit * 100)}%</span>` : ''}</button></li>`).join('');
  ul.hidden = !list.length;
  ul.onclick = (e) => { const b = e.target.closest('button'); if (b) pick(list[+b.dataset.i]); };
}
$('intake').onsubmit = (e) => {
  e.preventDefault(); const v = $('intakeText').value.trim(), url = linkIn(v);
  if (url) takeLink(url);
  else if (/^https?:|^www\./i.test(v)) $('guide').innerHTML = '<p class="note bad">Only YouTube and YouTube Music links work. For anything else, save the song and open it here.</p>';
  else if (v) takeName(v);
  else { $('intakeText').focus(); $('guide').innerHTML = '<p class="note">Paste a YouTube Music link, or type an artist and song.</p>'; }
};
$('pickFiles').onclick = () => $('files').click();
$('files').onchange = (e) => { takeFiles(e.target.files); e.target.value = ''; };
$('audioPick').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f || !doc) return; P.attach(f); say('Song added. Press play to check the times.', canTime() ? { act: 'Time every word', do: () => timeDoc(doc) } : {}); };
if (os !== 'ios') { $('files').accept = 'audio/*,video/*,.srt,.vtt,.lrc,.txt,.sbv,.flac,.opus,.m4a'; $('audioPick').accept = 'audio/*,video/*,.flac,.opus,.m4a'; }   // iOS greys out files it can't name
let depth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); depth++; $('drop').hidden = false; } });
addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
addEventListener('drop', (e) => { if (!e.dataTransfer) return; e.preventDefault(); depth = 0; $('drop').hidden = true; if (e.dataTransfer.files.length) takeFiles(e.dataTransfer.files); else { const u = linkIn(e.dataTransfer.getData('text')); if (u) { go(''); takeLink(u); } } });
addEventListener('paste', (e) => {
  if (/INPUT|TEXTAREA/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
  const files = e.clipboardData.files, text = e.clipboardData.getData('text'); if (files.length) { takeFiles(files); return; }
  const u = linkIn(text); if (u) { go(''); takeLink(u); } else if (/-->|^\s*\[\d+:\d/m.test(text)) { const d = fromText(text, 'Pasted lyrics'); if (d) { addDoc(d); go(d.id); } }
});
let pasteFor = null;
function openPasteBox(d) {
  pasteFor = d; $('pasteNote').innerHTML = d ? `Copy the lyrics from Genius or anywhere else and paste them here. They’re lined up with the words that were heard. <a target="_blank" rel="noopener" href="https://genius.com/search?q=${encodeURIComponent(`${d.artist} ${d.title}`.trim())}">Find it on Genius</a>` : 'Plain lyrics, .lrc lyrics or .srt subtitles all work.';
  openDialog('dPaste'); if (!touch) $('pasteText').focus();
}
$('openPaste').onclick = () => openPasteBox(null);
$('pasteGo').onclick = () => {
  const text = $('pasteText').value; if (!text.trim()) { say('There’s nothing here yet.'); return; }
  if (pasteFor) {
    const syn = C.parseSynced(text), lines = syn ? syn.lines : C.parseLyrics(text); if (!lines.length) { say('No lyrics were found in that.'); return; }
    const found = useLyrics(pasteFor, { label: 'lyrics you pasted', lines, times: syn && syn.times }); closeDialogs(); $('pasteText').value = '';
    say(found < .3 ? `Only ${Math.round(found * 100)}% of these words were heard. Are they for this song?` : 'Lyrics lined up', { act: 'Undo', do: () => undo(pasteFor) });
  } else { const d = fromText(text, 'Pasted lyrics'); if (!d) { say('No lyrics were found in that.'); return; } addDoc(d); $('pasteText').value = ''; go(d.id); }
};

/* ---------- the open song ---------- */
const canTime = () => doc && doc.hasAudio && (!doc.lang || doc.lang === 'en' || doc.lang === 'auto');
let showWhich, showView;
function showSong() {
  if (!doc) return; const s = doc.state, rows = rowsOf(doc), lyr = s.on === 'lyrics' && !!s.lyrics, heardKind = s.kind === 'word';
  for (const k of ['title', 'artist']) if (document.activeElement !== $(k)) $(k).value = doc[k] === 'Untitled' ? '' : doc[k];
  $('which').hidden = !s.lyrics; showWhich(lyr ? 'lyrics' : 'heard'); showView(view);
  $('undo').disabled = !doc.undo.length; $('redo').disabled = !doc.redo.length;
  $('sheet').hidden = view !== 'sheet'; $('file').hidden = view !== 'file'; if (view === 'file') $('file').value = textOf(doc);
  const ps = R.problems(rows), guessed = ps.filter((p) => p.why === 'guess').length, al = $('alert');
  const hint = !doc.sample && !ps.length && (!doc.hasAudio ? 'sound' : !prefs.knowsSheet ? 'know' : '');
  al.hidden = !ps.length && !doc.sample && !hint;
  if (hint === 'sound') al.innerHTML = '<p>Add the song to hear it and check the times.</p><button class="btn" data-do="add">Add the song</button>';
  else if (hint) al.innerHTML = `<p><b>Press a time</b> to hear the song from there. <b>Press a word</b> to fix it.</p><button class="btn" data-do="know">Got it</button>`;
  else if (doc.sample && !ps.length) al.innerHTML = '<p>A made-up song to try things on. Press play, then press any time or word.</p>';
  else if (ps.length) al.innerHTML = guessed === rows.length ? `<p>These lyrics have no times yet.</p><button class="btn" data-do="${doc.hasAudio ? 'tap' : 'add'}">${doc.hasAudio ? 'Tap them in' : 'Add the song'}</button>`
    : `<p>${plural(ps.length, 'line needs', 'lines need')} a second look.</p>${guessed > 1 ? `<button class="btn" data-do="drop">Remove ${guessed} guessed</button>` : ''}${doc.hasAudio ? '' : '<button class="btn phone-only" data-do="add">Add the song</button>'}<button class="btn" data-do="next">Show me</button>`;
  // Lyrics
  const m = s.match;
  $('wrong').hidden = !heardKind || doc.sample; $('wrong').textContent = m ? 'Wrong lyrics?' : 'Find the real lyrics';
  $('sumLyrics').textContent = m ? `${Math.round(s.found * 100)}% heard` : '';
  $('matchNote').innerHTML = m ? `Using ${esc(m.label)}.${doc.how ? ` Heard by ${esc(doc.how)}.` : ''}` : doc.sample ? 'The sample’s lyrics aren’t in any database. With your own song, its real lyrics appear here.' : heardKind ? 'These are the words as they were heard. Find the real lyrics to correct them.' : 'Find another version, or paste your own.';
  const ft = $('findText'), name = `${doc.artist && !doc.sample ? doc.artist + ' ' : ''}${doc.title}`;
  if (ft._for !== doc.id || ft.value === ft._was) { if (ft._for !== doc.id) $('findNote').hidden = true; ft.value = ft._was = name; ft._for = doc.id; }
  results($('results'), doc.results || [], m && m.id, (c) => { useLyrics(doc, c); say(`Using ${c.title} by ${c.artist}`, { act: 'Undo', do: () => undo(doc) }); });
  $('dropLyrics').hidden = !m;
  const fx = m && !lyr ? C.lyricFixes(R.heardWords(s.heard), m.lines) : null; $('fixWords').hidden = !fx || !fx.changed; if (fx && fx.changed) { $('fixWords').textContent = `Fix ${plural(fx.changed, 'misheard word')}`; $('fixWords').onclick = () => commit(doc, { heard: R.applyFixes(doc.state.heard, fx.texts) }, { say: `Fixed ${plural(fx.changed, 'word')}` }); }
  // Timing
  if (document.activeElement !== $('offset')) $('offset').value = (s.offset > 0 ? '+' : s.offset < 0 ? '−' : '') + Math.abs(s.offset).toFixed(2) + ' s';
  const voiced = rows.filter((r) => r.src === 'aligned').length; $('sumTiming').textContent = s.offset ? `moved ${s.offset > 0 ? '+' : '−'}${Math.abs(s.offset).toFixed(2)} s` : voiced ? `${voiced} of ${rows.length} by voice` : '';
  $('alignBox').hidden = doc.sample; $('alignGo').textContent = voiced ? 'Time every word again' : 'Time every word'; $('alignGo').disabled = doc.hasAudio && !canTime();
  $('alignNote').textContent = !doc.hasAudio ? 'Needs the song’s sound. Add it first.' : canTime() ? 'Finds each word in the singing. Lines you timed yourself stay as they are.' : 'Works for songs in English.';
  // Line breaks
  $('foldLines').hidden = lyr || !doc.cues.length || !heardKind; $('sumLines').textContent = plural(rows.length, 'line');
  showRules();
}
function showRules() {
  $('gap').value = prefs.gap; $('gapOut').textContent = prefs.gap.toFixed(2) + ' s'; $('maxChars').value = prefs.maxChars; $('maxOut').textContent = plural(prefs.maxChars, 'letter');
  for (const k of ['capitalBreak', 'capitalize', 'trimPunct', 'censor']) $(k).checked = prefs[k];
  $('censorBox').hidden = !prefs.censor; showStyle(prefs.censorStyle); $('sumWords').textContent = prefs.censor ? 'clean version' : '';
  for (const k of ['censorAlso', 'censorNever']) if (document.activeElement !== $(k)) $(k).value = prefs[k];
}
let showStyle;
function regroup() {
  if (!doc || !doc.cues.length) return; const s = doc.state;
  commit(doc, { heard: R.rowsFromTokens(tokensOf(doc, s.kind), s.kind, prefs, s.heard) }, { key: 'rules' });
}
on('doc', (d) => { if (d === doc) showSong(); }); on('pref', () => { if (doc) { showRules(); if (view === 'file') $('file').value = textOf(doc); } });
$('alert').onclick = (e) => { const b = e.target.closest('[data-do]'); if (!b) return; const k = b.dataset.do; if (k === 'next') { if (view !== 'sheet') { view = 'sheet'; showSong(); } Sheet.nextProblem(); } else if (k === 'tap') Sheet.startTap(); else if (k === 'add') $('audioPick').click(); else if (k === 'know') { setPref('knowsSheet', true); showSong(); } else commit(doc, { [doc.state.on === 'lyrics' && doc.state.lyrics ? 'lyrics' : 'heard']: rowsOf(doc).filter((r) => r.src !== 'guess' || r.ok) }, { say: 'Guessed lines removed' }); };
for (const k of ['title', 'artist']) {
  $(k).oninput = () => { if (!doc) return; doc[k] = $(k).value.trim() || (k === 'title' ? 'Untitled' : ''); persist(doc); showSong(); if (view === 'file') $('file').value = textOf(doc); };
  $(k).onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
}
$('undo').onclick = () => undo(doc); $('redo').onclick = () => redo(doc);
function adjust(open) { document.body.classList.toggle('adjusting', open); if (open) $('closeAdjust').focus({ preventScroll: true }); }
$('openAdjust').onclick = () => adjust(true); $('closeAdjust').onclick = $('scrim').onclick = () => { adjust(false); if (!$('song').hidden) $('openAdjust').focus({ preventScroll: true }); };
$('findForm').onsubmit = async (e) => {
  e.preventDefault(); const d = doc, q = $('findText').value.trim(); if (!q) return; const n = $('findNote'); n.hidden = false; n.className = 'note'; n.textContent = 'Looking…';
  try {
    if (d.state.kind === 'word') { const top = await lookUp(d, q); n.textContent = top ? 'Using the closest match. Others are listed below.' : d.results.length ? 'None of these match what was heard very well. Pick one if it’s right.' : 'Nothing found. Check the spelling, or paste the lyrics.'; }
    else { d.results = rank(await find(q), R.heardWords(d.state.heard), d.length).slice(0, 6); n.textContent = d.results.length ? 'Pick one to use it.' : 'Nothing found. Check the spelling, or paste the lyrics.'; }
  } catch (err) { n.textContent = err.message; n.classList.add('bad'); }
  if (d === doc) showSong();
};
$('wrong').onclick = () => { $('foldLyrics').open = true; if (narrow()) adjust(true); $('findText').focus(); $('findText').select(); };
$('pasteLyrics').onclick = () => openPasteBox(doc); $('dropLyrics').onclick = () => commit(doc, { lyrics: null, match: null, on: 'heard', found: 0 }, { say: 'Back to the words as heard' });
const move = (by) => commit(doc, { offset: Math.round((doc.state.offset + by) * 1000) / 1000 }, { key: 'offset' });
$('earlier').onclick = () => move(-.05); $('later').onclick = () => move(.05);
$('offset').onfocus = (e) => e.target.select(); $('offset').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); move(e.key === 'ArrowUp' ? .05 : -.05); $('offset').value = doc.state.offset.toFixed(2); } };
$('offset').onblur = (e) => { const v = parseFloat(e.target.value.replace('−', '-').replace(',', '.').replace(/[^\d.+-]/g, '')); if (!isNaN(v)) commit(doc, { offset: Math.max(-600, Math.min(600, v)) }, { key: 'offset' }); showSong(); };
$('alignGo').onclick = async () => { if (!doc.hasAudio) { $('audioPick').click(); return; } await hwReady; if (await okToFetch()) { adjust(false); timeDoc(doc); say('Timing every word. You can keep working.'); } };
$('tapGo').onclick = () => { adjust(false); if (view !== 'sheet') { view = 'sheet'; showSong(); } Sheet.startTap(); };
$('tap').onpointerdown = (e) => { e.preventDefault(); Sheet.doTap(); }; $('tap').onclick = (e) => { if (e.detail === 0) Sheet.doTap(); }; $('tapDone').onclick = Sheet.endTap; segment($('tapMode'), 'v', Sheet.setTapMode);
$('gap').oninput = (e) => { setPref('gap', +e.target.value); regroup(); }; $('maxChars').oninput = (e) => { setPref('maxChars', +e.target.value); regroup(); };
$('capitalBreak').onchange = (e) => { setPref('capitalBreak', e.target.checked); regroup(); };
for (const k of ['capitalize', 'trimPunct', 'censor']) $(k).onchange = (e) => setPref(k, e.target.checked);
for (const k of ['censorAlso', 'censorNever']) $(k).oninput = (e) => setPref(k, e.target.value);
$('copy').onclick = () => copyDoc(doc); $('openSave').onclick = () => openSave(doc);

/* ---------- keys ---------- */
const mod = os === 'mac' || os === 'ios' ? '⌘' : 'Ctrl';
const KEYS = [['Space', 'Play or pause'], ['← →', 'Back or forward 2 seconds'], ['↑ ↓', 'Line before or after'], ['N', 'Next line to check'], [`${mod} Z`, 'Undo'], [`${mod} Shift Z`, 'Redo'], [`${mod} C`, 'Copy for Metrolist'], [`${mod} S`, 'Save as a file'], [`${mod} V`, 'Paste a link or lyrics anywhere'], ['?', 'This help']];
addEventListener('keydown', (e) => {
  const ctl = e.ctrlKey || e.metaKey, typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox', k = e.key;
  if (k === 'Escape') { if (!$('pop').hidden) { e.preventDefault(); Sheet.closePop(); } else if (Sheet.tapping()) Sheet.endTap(); else adjust(false); return; }
  if (document.querySelector('dialog[open]')) return;
  if (ctl && k.toLowerCase() === 's' && doc) { e.preventDefault(); Sheet.closePop(); openSave(doc); return; }
  if (typing) return;
  if (k === '?') { openHelp(); return; }
  if (!doc) return;
  if (ctl && k.toLowerCase() === 'z') { e.preventDefault(); Sheet.closePop(); (e.shiftKey ? redo : undo)(doc); return; }
  if (ctl && k.toLowerCase() === 'c' && !String(getSelection())) { e.preventDefault(); copyDoc(doc); return; }
  if (ctl && k.toLowerCase() === 'y') { e.preventDefault(); redo(doc); return; }
  if (ctl || e.altKey || !$('pop').hidden) return;
  if (k === ' ') { if (Sheet.tapping()) { e.preventDefault(); if (!e.repeat) Sheet.doTap(); } else if (!/^(BUTTON|SUMMARY|A)$/.test(e.target.tagName) || e.target.closest('#sheet')) { e.preventDefault(); P.toggle(); } return; }
  if (e.target.closest('#sheet, #wave, #adjust')) return;
  if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); P.seek(P.time() + (k === 'ArrowLeft' ? -2 : 2)); }
  else if (k === 'ArrowUp' || k === 'ArrowDown') { const t = P.time(), st = rowsOf(doc).map((r) => R.startOf(r) + doc.state.offset), to = k === 'ArrowDown' ? st.find((s) => s > t + .05) : st.filter((s) => s < t - .6).pop(); if (to !== undefined) { e.preventDefault(); P.seek(to); } }
  else if (k.toLowerCase() === 'n') Sheet.nextProblem();
});
function openHelp() { $('helpYt').innerHTML = guide(false) || '<h3>YouTube</h3><p>Paste a link above, or share a song to this app from YouTube or YouTube Music.</p>'; openDialog('dHelp'); }
$('openHelp').onclick = openHelp; $('keys').innerHTML = KEYS.map(([k, w]) => `<span>${k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</span><span>${w}</span>`).join('');
if (touch) $('keys').parentElement.hidden = true;

/* ---------- installing, sharing to, offline ---------- */
let installer = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installer = e; showInstall(); });
addEventListener('appinstalled', () => { installer = null; showInstall(); });
function showInstall() {
  const box = $('installBox'), alone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  box.hidden = false;
  if (app || alone) box.hidden = true;
  else if (installer) { box.innerHTML = '<button class="btn">Install it as an app</button>'; box.firstChild.onclick = () => installer.prompt(); }
  else if (os === 'ios') box.textContent = 'To keep it on your Home Screen: press Share, then Add to Home Screen.';
  else box.hidden = true;
}
async function arrived() {
  const q = new URLSearchParams(location.search); if (![...q.keys()].length) return;
  history.replaceState(null, '', location.pathname + location.hash);
  if (q.get('shared') === 'files') {
    const c = await caches.open('shared'), files = [];
    for (const r of await c.keys()) { const res = await c.match(r); files.push(new File([await res.blob()], decodeURIComponent(res.headers.get('x-name') || 'song'), { type: res.headers.get('content-type') || '' })); await c.delete(r); }
    if (files.length) { takeFiles(files); return; }
  }
  const text = ['url', 'text', 'title', 'q'].map((k) => q.get(k) || '').join(' ').trim(), u = linkIn(text);
  if (u) takeLink(u); else if (text) { $('intakeText').value = text; takeName(text); }
}
window.wlfOpen = (text) => { const u = linkIn(text); go(''); if (u) takeLink(u); else if (text) { $('intakeText').value = text.slice(0, 200); takeName(text.slice(0, 200)); } };      // the Android app hands over shared text
window.wlfFile = async (url, name, type) => { const b = await (await fetch(url)).blob(); takeFiles([new File([b], name, { type })]); };                                       // …and shared files
window.wlfBack = () => { if (!$('pop').hidden) Sheet.closePop(); else if (document.querySelector('dialog[open]')) closeDialogs(); else if (document.body.classList.contains('adjusting')) adjust(false); else if (Sheet.tapping()) Sheet.endTap(); else if (doc) go(''); else return false; return true; };
if ('launchQueue' in window) launchQueue.setConsumer(async (p) => { if (p.files && p.files.length) takeFiles(await Promise.all(p.files.map((f) => f.getFile()))); });
let touched = false;
for (const e of ['pointerdown', 'keydown', 'dragenter', 'change', 'paste']) addEventListener(e, () => { touched = true; }, { capture: true, once: true });
async function offline() {
  if (!('serviceWorker' in navigator) || onHelper || app || location.protocol === 'file:') return;
  const had = navigator.serviceWorker.controller;
  try { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; } catch { return; }
  // The service worker lets the processor path use every core. Without a graphics card that matters a lot, so on
  // the very first visit the page quietly reloads itself once, before anything has been started.
  await hwReady;
  if (!had && !self.crossOriginIsolated && !hw.gpu && !touched && !sessionStorage.getItem('cores') && !jobs.length && !doc && !$('intakeText').value) { sessionStorage.setItem('cores', '1'); location.reload(); }
}

/** The page died in the middle of a song last time: almost always the device running out of memory. */
async function ranOut() {
  const t = await trying.left(); if (!t) return;
  const again = t.url || t.blob ? { act: 'Try again', stay: true, do: () => { go(''); addSong({ url: t.url, blob: t.blob, title: t.url ? '' : t.name }); } } : { stay: true };
  if (t.pieces > 0.5) { setPref('pieceMb', Math.max(0.5, t.pieces / 2)); say(`“${t.title}” didn’t finish last time, most likely because this device ran out of memory. Songs are now cut into ${prefs.pieceMb} MB pieces.`, again); return; }
  if (t.pieces) { say(`“${t.title}” didn’t finish, even in the smallest pieces. Close other apps, or pick a lighter choice under Accuracy.`, again); return; }
  setPref('overflowed', true); if (prefs.pieces === 'off') setPref('pieces', 'on');
  say(`“${t.title}” didn’t finish last time, most likely because this device ran out of memory. Songs are now worked on in ${prefs.pieceMb} MB pieces.`, again);
}

/* ---------- start ---------- */
showWhich = segment($('which'), 'on', (v) => commit(doc, { on: v })); showView = segment($('views'), 'view', (v) => { view = v; showSong(); if (v === 'sheet') Sheet.render(); });
showStyle = segment($('censorStyle'), 'v', (v) => setPref('censorStyle', v));
$('version').textContent = VERSION;
if (!narrow()) $('foldTiming').open = true;
applyLook(); initLook(inPieces); initDevice(); initSave(); P.initPlayer(); showJobs(); demo(true); showInstall();
start();
async function start() {
  await restore(); showLibrary(); route(); await ranOut(); await arrived(); offline();
  if (app && app.ready) app.ready();
  try { if (navigator.storage && navigator.storage.persist && docs.length) navigator.storage.persist(); } catch { /* fine */ }
}
if (phone) document.documentElement.classList.add('phone');
on('doc', (d) => { if (!d.sample && d.undo.length === 1 && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); });
