// The whole thing for real on a Linux processor: models from Hugging Face, a spoken clip, no mock-ups.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
test.skip(!process.env.CLIP, 'needs CLIP=clip.wav');
test.describe.configure({ mode: 'serial' });
test.setTimeout(420_000);
const LINES = ['The harbour lights are humming low tonight', 'And every boat is drifting home', 'I count the waves and count the stars', 'Nobody is waiting on the shore'];

async function start(page, model) {
  await page.addInitScript((m) => localStorage.setItem('wlf.prefs', JSON.stringify({ model: m })), model);
  await page.route('https://lrclib.net/**', (r) => r.fulfill({ json: [{ id: 1, trackName: 'Clip', artistName: 'Linux', duration: 0, plainLyrics: LINES.join('\n') }], headers: { 'access-control-allow-origin': '*' } }));
  await page.goto('/'); await page.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await page.waitForTimeout(1500); await page.reload();
  expect(await page.evaluate(() => self.crossOriginIsolated), 'every core is usable').toBe(true);
  await page.locator('#files').setInputFiles({ name: 'Linux - Clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(process.env.CLIP) });
  await expect(page.locator('.job .steps')).toBeVisible();
}
const result = (page) => page.evaluate(() => [...document.querySelectorAll('#sheet .ln p')].map((p) => p.innerText.replace(/\s+/g, ' ').trim()));

test('Base hears the words and matches the lyrics', async ({ page }) => {
  const t = Date.now(); await start(page, 'base');
  await expect(page.locator('#song')).toBeVisible({ timeout: 300_000 });
  expect(await result(page)).toEqual(LINES);
  console.log(`base: ${((Date.now() - t) / 1000).toFixed(0)} s, heard ${await page.locator('#sumLyrics').innerText()}`);
});
test('LRCGen takes the music away and times every word', async ({ page }) => {
  const t = Date.now(); await start(page, 'lrcgen');
  await expect(page.locator('#song')).toBeVisible({ timeout: 400_000 });
  expect(await result(page)).toEqual(LINES);
  await expect(page.locator('#matchNote')).toContainText('LRCGen with');                             // not quietly replaced by something else
  const by = await page.locator('#sumTiming').textContent(); expect(by).toContain('by voice');
  console.log(`lrcgen: ${((Date.now() - t) / 1000).toFixed(0)} s, ${by}`);
  await page.locator('#views [data-view=file]').click();
  const text = await page.locator('#file').inputValue(), times = [...text.matchAll(/<(\d\d):(\d\d\.\d+)>/g)].map((m) => +m[1] * 60 + +m[2]);
  expect(times.length).toBe(LINES.join(' ').split(' ').length); for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
});
test.describe('without every core (as inside the Android app)', () => {
  test.use({ serviceWorkers: 'block' });
  test('several listeners share a longer song and put it back in order', async ({ page }) => {
    const one = fs.readFileSync(process.env.CLIP), head = one.indexOf('data') + 8, sound = one.subarray(head), times = 7, wav = Buffer.concat([one.subarray(0, head), ...Array(times).fill(sound)]);
    wav.writeUInt32LE(head - 8 + sound.length * times, 4); wav.writeUInt32LE(sound.length * times, head - 4);
    await page.addInitScript(() => sessionStorage.setItem('cores', '1'));
    await page.route('https://lrclib.net/**', (r) => r.fulfill({ json: [], headers: { 'access-control-allow-origin': '*' } }));
    const listen = async (gentle) => {                                                             // "go easy" on four cores means one listener
      await page.goto('/'); await page.evaluate((g) => localStorage.setItem('wlf.prefs', JSON.stringify({ model: 'tiny', pieces: 'on', gentle: g })), gentle); await page.reload();
      expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(false);
      await page.locator('#files').setInputFiles({ name: 'Linux - Long.wav', mimeType: 'audio/wav', buffer: wav });
      let most = 0; const t = Date.now(); while (!(await page.locator('#song').isVisible())) { most = Math.max(most, page.workers().length); await page.waitForTimeout(300); if (Date.now() - t > 300_000) throw new Error('too slow'); }
      await page.evaluate(() => { const b = document.querySelector('#views [data-view=file]'); b.click(); }); return { most, secs: Math.round((Date.now() - t) / 1000), text: await page.locator('#file').inputValue() };
    };
    const one1 = await listen(true), many = await listen(false); console.log(`side by side: ${many.most} listeners ${many.secs} s, one (going easy) ${one1.secs} s, ${many.text.trim().split('\n').length} lines`);
    expect(one1.most).toBe(1); expect(many.most).toBeGreaterThan(1); expect(many.text).toBe(one1.text);
  });
});
test('ELYSY fits on a processor too', async ({ page }) => {
  const t = Date.now(); await start(page, 'elysy');
  await expect(page.locator('#song')).toBeVisible({ timeout: 400_000 });
  expect(await result(page)).toEqual(LINES);
  await expect(page.locator('#matchNote')).toContainText('ELYSY with');                              // not quietly replaced by something else
  const by = await page.locator('#sumTiming').textContent(); expect(by).toContain('by voice');
  console.log(`elysy: ${((Date.now() - t) / 1000).toFixed(0)} s, ${by}`);
});
test('Stop really stops the work', async ({ page }) => {
  await start(page, 'base');
  await expect.poll(() => page.workers().length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.locator('.job button').click();
  await expect(page.locator('.job')).toHaveCount(0);
  await expect.poll(() => page.workers().length).toBe(0);
});
