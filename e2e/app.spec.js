// What a person does with the page, in real browsers.
import { test as base, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const SRT = [['we', 1, 1.2], ['sale', 1.2, 1.5], ['the', 1.5, 1.7], ['silva', 1.7, 2.1], ['sea', 2.1, 2.5], ['nobody', 3.4, 3.8], ['cares', 3.8, 4.2]]
  .map(([w, s, e], i) => `${i + 1}\n00:00:0${s.toFixed(3).replace('.', ',')} --> 00:00:0${e.toFixed(3).replace('.', ',')}\n${w}\n`).join('\n');
const LYRICS = [{ id: 7, trackName: 'Silver Sea', artistName: 'The Testers', duration: 6, syncedLyrics: '[00:01.00] We sail the silver sea\n[00:03.40] Nobody cares', plainLyrics: '' }];

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    await page.addInitScript(() => sessionStorage.setItem('cores', '1'));          // no one-time reload in the middle of a test
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://lrclib.net/**', (r) => r.fulfill({ json: /nothing/.test(r.request().url()) ? [] : LYRICS, headers: { 'access-control-allow-origin': '*' } }));
    await use(page);
    expect(errors, 'no errors on the page').toEqual([]);
  },
});
test.use({ serviceWorkers: 'block' });          // otherwise made-up answers don't reach pages in WebKit
const openFile = async (page, name = 'The Testers - Silver Sea.srt', text = SRT) => {
  await page.goto('/');
  await page.locator('#files').setInputFiles({ name, mimeType: 'application/x-subrip', buffer: Buffer.from(text) });
  await expect(page.locator('#song')).toBeVisible();
};
const sheet = (page) => page.locator('#sheet .ln p').allInnerTexts().then((l) => l.map((x) => x.replace(/\s+/g, ' ').trim()));
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('home says what it is for and fits the screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Word-by-word lyrics for Metrolist');
  await expect(page.locator('#usingText')).not.toHaveText('…'); await expect(page.locator('#usingNote')).toContainText('download');
  await page.locator('#lang').selectOption({ label: 'Spanish' }); await expect(page.locator('#langName')).toHaveText('Spanish');
  expect(await fits(page)).toBe(true);
});

test('nothing is cut off, from the smallest phone to a wide screen', async ({ page }) => {
  await page.goto('/#sample'); await expect(page.locator('.ln')).toHaveCount(6);
  const cut = () => page.evaluate(() => [...document.querySelectorAll('button, input, h1, p, .card, .intake')].filter((e) => e.offsetParent && !e.closest('#adjust, .demo, .sr') && !e.matches('.skip, .sr')).filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.id || e.className || e.tagName));
  for (const w of [320, 360, 390, 430, 600, 768, 1021, 1366, 1920]) {
    await page.setViewportSize({ width: w, height: 800 });
    expect(await cut(), `song at ${w}`).toEqual([]);
  }
  await page.locator('#goHome').click();
  for (const w of [320, 360, 390, 430, 600, 768, 1021, 1366, 1920]) { await page.setViewportSize({ width: w, height: 800 }); expect(await cut(), `home at ${w}`).toEqual([]); }
});

test('a song in pieces is the same sound as the whole song', async ({ page }) => {
  // Catch what the listening model is given, both ways.
  await page.addInitScript(() => { window.heard = []; window.Worker = class { postMessage(m) { if (m.audio) window.heard.push(Float32Array.from(m.audio)); setTimeout(() => this.onmessage({ data: { type: 'done', words: [{ text: 'la', start: 1, end: 2 }] } }), 50); } terminate() {} }; });
  const n = 44100 * 18, wav = Buffer.alloc(44 + n * 4); wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 4, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(176400, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const v = Math.round(9000 * Math.sin(i * i / 4e8 + i / 30)); wav.writeInt16LE(v, 44 + i * 4); wav.writeInt16LE(v, 46 + i * 4); }
  const notes = [];
  for (const on of [false, true]) {
    await page.goto('/'); await page.evaluate(() => document.getElementById('openLook').click());
    await page.locator('#pieces').setChecked(on);
    if (on) { await page.locator('#pieceMb').fill('0.5'); await expect(page.locator('#pieceOut')).toContainText('0.5 MB'); await expect(page.locator('#pieceBox')).toContainText('not perfectly'); }
    await page.locator('#dLook [data-close]').click();
    await page.evaluate(() => { new MutationObserver(() => { const t = document.querySelector('.job .note'); if (t && /piece/.test(t.textContent)) window.saw = t.textContent; }).observe(document.getElementById('jobs'), { childList: true, subtree: true, characterData: true }); });
    await page.locator('#files').setInputFiles({ name: 'A - Tone.wav', mimeType: 'audio/wav', buffer: wav });
    await expect(page.locator('#song')).toBeVisible();
    notes.push(await page.evaluate(() => window.saw || '')); if (!on) await page.evaluate(() => { sessionStorage.whole = JSON.stringify([...window.heard[0]].filter((_, i) => i % 7 === 0).map((x) => +x.toFixed(4))); sessionStorage.n = window.heard[0].length; });
  }
  expect(notes[0]).toBe(''); expect(notes[1]).toMatch(/piece \d of [67]/);
  const d = await page.evaluate(() => { const a = JSON.parse(sessionStorage.whole), b = window.heard[0]; let worst = 0; a.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - (b[i * 7] || 0))); }); return { worst, length: Math.abs(b.length - +sessionStorage.n) }; });
  expect(d.length).toBeLessThan(16); expect(d.worst).toBeLessThan(0.02);
});

test('a phone that ran out of memory is told, switched to pieces, and offered another try', async ({ page }) => {
  const crash = async (pieces) => { await page.addInitScript((p) => { if (location.protocol !== 'http:') return; if (!sessionStorage.getItem('d' + p)) { sessionStorage.setItem('d' + p, '1'); localStorage.setItem('wlf.trying', JSON.stringify({ title: 'Long Song', url: 'https://youtu.be/abc123', name: '', pieces: p })); } }, pieces); await page.goto('/'); };
  await crash(0); await expect(page.locator('.toast')).toContainText('ran out of memory'); await expect(page.locator('.toast')).toContainText('1 MB pieces'); await expect(page.locator('.toast').getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wlf.prefs')).overflowed)).toBe(true);
  await crash(1); await expect(page.locator('.toast')).toContainText('0.5 MB pieces');
});

test('a model that does not fit steps down to a lighter one, in plain words', async ({ page }) => {
  const full = 'failed to call OrtRun(). ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc';
  const wav = Buffer.alloc(44 + 96000); wav.write('RIFF', 0); wav.writeUInt32LE(96036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(96000, 40);
  await page.addInitScript((full) => {
    window.ran = []; window.Worker = class { constructor(u) { this.u = u; } postMessage(m) {
      const say = (d) => setTimeout(() => this.onmessage({ data: d }), 30);
      if (/separator/.test(this.u)) { window.ran.push('voice'); return say({ type: 'error', message: full }); }
      if (m.type === 'align') { window.ran.push('align'); return say({ type: 'error', message: full }); }
      const size = /whisper-(\w+)/.exec(m.model)[1]; window.ran.push(size); if (size !== window.fits) return say({ type: 'error', message: full });
      say({ type: 'done', words: [['we', .2], ['sale', .5], ['the', .8], ['silva', 1], ['sea', 1.4], ['nobody', 2], ['cares', 2.5]].map(([text, start]) => ({ text, start, end: start + .25 })) });
    } terminate() {} };
  }, full);
  const go = async (model, fits) => { await page.evaluate((m) => localStorage.setItem('wlf.prefs', JSON.stringify({ model: m })), model); await page.reload(); await page.evaluate((f) => { window.fits = f; }, fits); await page.locator('#files').setInputFiles({ name: 'The Testers - Silver Sea.wav', mimeType: 'audio/wav', buffer: wav }); };
  await page.goto('/');
  await go('small', 'tiny'); await expect(page.locator('#song')).toBeVisible();
  await expect(page.locator('.toast')).toContainText('listened with Tiny, because Small didn’t fit'); expect(await page.evaluate(() => window.ran)).toEqual(['small', 'base', 'tiny']);
  await page.locator('#back').click();
  await go('elysy', await page.evaluate(() => (/Android|iPhone/.test(navigator.userAgent) ? 'tiny' : 'base'))); await expect(page.locator('#song')).toBeVisible();
  await expect(page.locator('.toast')).toContainText(/ready, but/); expect(await sheet(page)).toEqual(['We sail the silver sea', 'Nobody cares']);
  await page.locator('#back').click();
  await go('tiny', 'none'); await expect(page.locator('.toast')).toContainText('lighter choice'); await expect(page.locator('.toast')).not.toContainText('OrtRun');
});

test('a long title never pushes the page wider while a song is worked on', async ({ page }) => {
  await page.addInitScript(() => { window.Worker = class { postMessage() { setTimeout(() => this.onmessage({ data: { type: 'download', loaded: 1e6, total: 41e6 } }), 100); } terminate() {} }; });
  const wav = Buffer.alloc(44 + 96000); wav.write('RIFF', 0); wav.writeUInt32LE(96036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(96000, 40);
  await page.goto('/'); await page.locator('#files').setInputFiles({ name: 'HOMESICKWANDERLUST AND ALSO A VERY LONG TITLE THAT KEEPS GOING.wav', mimeType: 'audio/wav', buffer: wav });
  await expect(page.locator('.job .note')).toContainText('Only needed once');
  for (const w of [320, 360, 393, 412, 600, 820, 1366]) {
    await page.setViewportSize({ width: w, height: 800 });
    expect(await page.evaluate(() => [...document.querySelectorAll('.job, .job *, #steps p, .hero *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.demo')).map((e) => e.className || e.tagName)), `at ${w}`).toEqual([]);
  }
});

test('sample plays and words fill in', async ({ page }) => {
  await page.goto('/#sample');
  await expect(page.locator('.ln')).toHaveCount(6);
  await expect.poll(() => page.locator('#audio').getAttribute('src')).toBeTruthy();
  await page.locator('.at').nth(1).click();
  await expect(page.locator('#sheet')).toHaveClass(/playing/);
  await expect(page.locator('.ln').nth(1)).toHaveClass(/now/);
  await expect.poll(() => page.locator('.ln').nth(1).locator('.w.sung').count(), { timeout: 8000 }).toBeGreaterThan(1);
  await page.locator('#play').click();
  await expect(page.locator('#sheet')).not.toHaveClass(/playing/);
});

test('fix, retime, split and join words, with undo', async ({ page }) => {
  await openFile(page);
  expect(await sheet(page)).toEqual(['We sale the silva sea', 'Nobody cares']);
  await page.locator('#sheet .w', { hasText: 'sale' }).click();
  await page.locator('#popText').fill('sail'); await page.locator('#popText').press('Enter');
  expect((await sheet(page))[0]).toBe('We sail the silva sea');
  await page.locator('#sheet .w', { hasText: 'silva' }).click();
  await page.getByRole('button', { name: 'Later by 0.05 seconds' }).click();
  await expect(page.locator('#popTime')).toHaveValue('0:01.75');
  await page.getByRole('button', { name: 'Start a new line here' }).click();
  expect(await sheet(page)).toEqual(['We sail the', 'Silva sea', 'Nobody cares']);
  await page.locator('#sheet .more').nth(1).click();
  await page.getByRole('button', { name: 'Join to the line above' }).click();
  expect(await sheet(page)).toHaveLength(2);
  for (let i = 0; i < 4; i++) await page.locator('#undo').click();
  expect((await sheet(page))[0]).toBe('We sale the silva sea');
  await expect(page.locator('#undo')).toBeDisabled();
});

test('the text for Metrolist has a time on every word', async ({ page, isMobile }) => {
  await openFile(page);
  if (!isMobile) await page.locator('#views [data-view=file]').click();
  const want = '[00:01.00] <00:01.00>We <00:01.200>sale <00:01.500>the <00:01.700>silva <00:02.100>sea\n[00:03.40] <00:03.40>Nobody <00:03.800>cares\n';
  if (!isMobile) { await expect(page.locator('#file')).toHaveValue(want); return; }
  await page.locator('#openSave').click(); expect(await page.locator('#saveEg').textContent()).toBe(want);   // phones see it when saving
});

test('someone new gets from a link to Metrolist in two presses, and always sees the way back', async ({ page, isMobile }) => {
  const wav = Buffer.alloc(44 + 16000 * 2 * 3); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 96000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(96000, 40);
  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };
  await page.route('http://127.0.0.1:47823/**', (r) => (r.request().url().includes('/status') ? r.fulfill({ json: { helper: 'whisper-lyric-fetcher', version: '3.0.0' }, headers: cors }) : r.fulfill({ body: wav, contentType: 'audio/wav', headers: { ...cors, 'x-title': 'Silver%20Sea', 'x-track': 'Silver%20Sea', 'x-artist': 'The%20Testers' } })));
  // A stand-in for the listening model; the real one is tested in listen.spec.js.
  await page.addInitScript(() => { window.Worker = class { postMessage() { const w = [['we', .2], ['sale', .5], ['the', .8], ['silva', 1], ['sea', 1.4], ['nobody', 2], ['cares', 2.5]].map(([text, start]) => ({ text, start, end: start + .25 })); setTimeout(() => this.onmessage({ data: { type: 'done', words: w } }), 300); } terminate() {} }; });
  await page.goto('/');
  await page.locator('#intakeText').fill('https://music.youtube.com/watch?v=abc12345678');
  await page.getByRole('button', { name: 'Get lyrics' }).click();                                        // press 1
  await expect(page.locator('#title')).toHaveValue('Silver Sea', { timeout: 15000 });
  await expect(page.locator('#alert')).toContainText('Press a word to fix it');
  expect(await sheet(page)).toEqual(['We sail the silver sea', 'Nobody cares']);
  await expect(page.getByRole('button', { name: 'Copy for Metrolist' })).toBeInViewport();               // press 2
  await expect(page.getByRole('button', { name: 'Your songs' })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Wrong lyrics?' })).toBeInViewport();
  await page.getByRole('button', { name: 'Got it' }).click(); await expect(page.locator('#alert')).toBeHidden();
  await page.getByRole('button', { name: 'Your songs' }).click(); await expect(page.locator('.song-card strong')).toHaveText('Silver Sea');
});

test('copy for Metrolist', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test read the clipboard');
  await openFile(page);
  await page.locator('#copy').click();
  await expect(page.locator('.toast')).toContainText('In Metrolist');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('[00:01.00] <00:01.00>We <00:01.200>sale');
});

test('real lyrics: find, use, fix misheard words', async ({ page, isMobile }) => {
  await openFile(page);
  await page.getByRole('button', { name: 'Find the real lyrics' }).click();
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(page.locator('#matchNote')).toContainText('Silver Sea by The Testers');
  if (isMobile) await page.locator('#closeAdjust').click();
  expect(await sheet(page)).toEqual(['We sail the silver sea', 'Nobody cares']);
  await page.locator('#which [data-on=heard]').click();
  expect((await sheet(page))[0]).toBe('We sale the silva sea');
  if (isMobile) await page.locator('#openAdjust').click();
  await page.locator('#fixWords').click();
  if (isMobile) await page.locator('#closeAdjust').click();
  expect((await sheet(page))[0]).toBe('We sail the silver sea');
});

test('an artist and song gives its lyrics without any sound', async ({ page }) => {
  await page.goto('/');
  await page.locator('#intakeText').fill('the testers silver sea'); await page.locator('#intakeText').press('Enter');
  await page.locator('#pickList button').first().click();
  await expect(page.locator('#title')).toHaveValue('Silver Sea');
  expect(await sheet(page)).toEqual(['We sail the silver sea', 'Nobody cares']);
  await page.locator('#play').click();                                                         // silent clock
  await expect.poll(() => page.locator('#now').innerText()).not.toBe('0:00');
});

test('tapping times in', async ({ page, isMobile }) => {
  await openFile(page, 'words.txt', 'first line here\nsecond line here\nthird one');
  await expect(page.locator('#alert')).toContainText('no times yet');
  await page.locator('#copy').click(); await expect(page.locator('.toast')).toContainText('no times yet');
  if (isMobile) await page.locator('#openAdjust').click(); else if (!(await page.locator('#foldTiming').getAttribute('open') !== null)) await page.locator('#foldTiming summary').click();
  if (isMobile) await page.locator('#foldTiming summary').click();
  await page.locator('#tapGo').click();
  for (let i = 0; i < 3; i++) { await page.waitForTimeout(450); await page.locator('#tap').click(); }
  await expect(page.locator('#tapper')).toBeHidden();
  const at = (await page.locator('.at').allInnerTexts()).map((t) => +t.split(':')[1]);
  expect(at[0]).toBeGreaterThan(0.2); expect(at[1]).toBeGreaterThan(at[0]); expect(at[2]).toBeGreaterThan(at[1]);
});

test('songs are still there after a reload, with their edits', async ({ page }) => {
  await openFile(page);
  await page.locator('#title').fill('My name'); await page.locator('#title').press('Enter');
  await page.locator('#sheet .w', { hasText: 'silva' }).click(); await page.getByRole('button', { name: 'Remove this word' }).click();
  await page.waitForTimeout(700);
  await page.reload();
  await expect(page.locator('#title')).toHaveValue('My name');
  expect((await sheet(page))[0]).toBe('We sale the sea');
  await page.getByRole('button', { name: 'Your songs' }).click();
  await expect(page.locator('.song-card strong')).toHaveText('My name');
  await page.locator('.song-card [data-del]').click();
  await expect(page.locator('.song-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.locator('.song-card')).toHaveCount(1);
});

test('songs and settings from version 2 move over', async ({ page }) => {
  await page.addInitScript(([srt]) => {
    if (localStorage.getItem('seeded')) return; localStorage.setItem('seeded', '1');
    localStorage.setItem('srt-lyric-converter.v1.rules', JSON.stringify({ censor: true, gap: 0.7 }));
    localStorage.setItem('srt-lyric-converter.v1.session', JSON.stringify({ active: 0, docs: [{ name: 'Old song.srt', raw: srt, offset: 0.5, kinds: { word: { o: { 3: true }, e: { 1: 'sail' } } }, match: null }] }));
  }, [SRT]);
  await page.goto('/');
  await page.locator('.song-card button').first().click();
  expect(await sheet(page)).toEqual(['We sail the', 'Silva sea', 'Nobody cares']);
  await expect(page.locator('.at').first()).toHaveText('0:01.50');
  expect(await page.evaluate(() => document.getElementById('censor').checked)).toBe(true);
});

test('looks: dark, colour, letters and size are kept', async ({ page }) => {
  await page.goto('/');
  await page.locator('#openLook').click();
  await page.locator('#theme [data-v=dark]').click(); await page.locator('#palettes [data-v=lagoon]').click(); await page.locator('#faces [data-v=book]').click();
  await page.locator('#size').fill('1.4');
  await page.reload();
  const s = await page.evaluate(() => { const r = document.documentElement, v = (k) => r.style.getPropertyValue(k); return [r.hasAttribute('data-dark'), v('--ah'), v('--lyric'), v('--lyricface').includes('Newsreader')]; });
  expect(s).toEqual([true, '205', '1.4', true]);
});

test('saving as a file', async ({ page, isMobile }) => {
  await openFile(page);
  await page.locator('#openSave').click();
  await page.getByRole('radio', { name: /Subtitles, one per line/ }).check();
  await page.locator('#fileName').fill('{artist} - {title}');
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#saveFile').click()]);
  expect(d.suggestedFilename()).toMatch(/^The.Testers.-.Silver.Sea\.srt$/);
  expect(await fits(page)).toBe(true);
  if (!isMobile) { await page.keyboard.press('Escape'); await expect(page.locator('#dSave')).toBeHidden(); }
});

test('a YouTube link without the helper explains what to do on this device', async ({ page, isMobile, browserName }) => {
  await page.route('http://127.0.0.1:47823/**', (r) => r.abort());
  await page.goto('/');
  await page.locator('#intakeText').fill('https://music.youtube.com/watch?v=abc123'); await page.locator('#intakeText').press('Enter');
  const g = page.locator('#guide .guide');
  await expect(g).toContainText(isMobile ? (browserName === 'webkit' ? 'Save the song to Files' : 'Get the Android app') : 'youtube_audio_helper.py');
});

test.describe('offline', () => {
  test.use({ serviceWorkers: 'allow' });
  test('works with no connection after the first visit', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright can only take Chromium offline behind a service worker (real Firefox: checked by stopping the server)');
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise((r) => { navigator.serviceWorker.oncontrollerchange = r; }).then(() => 1)).then(() => 1));
  await page.waitForTimeout(500); await page.reload();
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
  await context.setOffline(true); await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goto('/#sample'); await expect(page.locator('.ln')).toHaveCount(6);
  });
});

for (const theme of ['light', 'dark']) test(`readable and usable by everyone (${theme})`, async ({ page }) => {
  test.slow();
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  const check = async (what) => { const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('.demo').analyze(); expect(r.violations.map((v) => `${what}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target + ' ' + (n.any[0] && n.any[0].message || '')).join(' | ')}`)).toEqual([]); };
  await page.goto('/'); await page.waitForTimeout(500); await check('home');
  for (const [b, d] of [['#openLook', 'look'], ['#openModels', 'models'], ['#openHelp', 'help'], ['#openPaste', 'paste']]) { await page.locator(b).click(); await page.waitForTimeout(200); await check(d); await page.keyboard.press('Escape'); }
  await openFile(page); await check('song');
  await page.locator('#sheet .w').nth(2).click(); await page.waitForTimeout(150); await check('word menu'); await page.keyboard.press('Escape');
  await page.locator('#openSave').click(); await page.waitForTimeout(200); await check('save');
});

test('by keyboard alone', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no keyboard');
  await openFile(page);
  await page.locator('#sheet .w').nth(1).focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown');
  await expect(page.locator('.ln').nth(1).locator('.w').nth(1)).toBeFocused();
  await page.keyboard.press('Enter'); await expect(page.locator('#popText')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.locator('#pop')).toBeHidden();
  await page.keyboard.press('Control+s'); await expect(page.locator('#dSave')).toBeVisible();
});
