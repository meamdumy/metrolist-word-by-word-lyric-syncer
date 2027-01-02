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
  const by = await page.locator('#sumTiming').textContent(); expect(by).toContain('by voice');
  console.log(`lrcgen: ${((Date.now() - t) / 1000).toFixed(0)} s, ${by}`);
  await page.locator('#views [data-view=file]').click();
  const text = await page.locator('#file').inputValue(), times = [...text.matchAll(/<(\d\d):(\d\d\.\d+)>/g)].map((m) => +m[1] * 60 + +m[2]);
  expect(times.length).toBe(LINES.join(' ').split(' ').length); for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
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
