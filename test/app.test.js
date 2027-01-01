// The parts of the page that don't need a browser: names, links, and choosing lyrics.
import test from 'node:test';
import assert from 'node:assert';
globalThis.matchMedia = () => ({ matches: false }); globalThis.document = { addEventListener() {}, querySelector: () => null, documentElement: { classList: { add() {} } } };
globalThis.window = globalThis; globalThis.location = { port: '', hostname: 'x' }; Object.defineProperty(globalThis, 'navigator', { value: { userAgent: '', storage: {} }, configurable: true }); globalThis.localStorage = { getItem: () => null, setItem() {} };
const { nameParts, rank, rankByName, find } = await import('../src/app/lyrics.js');

test('song names', () => {
  assert.deepStrictEqual(nameParts('Jack Harris - Real As Ever (Official Video).mp3'), { artist: 'Jack Harris', title: 'Real As Ever' });
  assert.deepStrictEqual(nameParts('03 - My_Song [Lyrics].m4a'), { artist: '', title: 'My Song' });
  assert.deepStrictEqual(nameParts('99 Problems.mp3'), { artist: '', title: '99 Problems' });
});
test('lyrics: best match first, no repeats, tidy names', async () => {
  const say = (t) => t.split(' ').map((text, i) => ({ text, start: i, end: i + 0.5 }));
  globalThis.fetch = async () => ({ ok: true, json: async () => [
    { id: 1, trackName: 'Other', artistName: 'B', plainLyrics: 'completely different words here\nnothing alike', duration: 10 },
    { id: 2, trackName: 'A - Song', artistName: 'A', syncedLyrics: '[00:01.00] we sail the silver sea\n[00:05.00] nobody cares', duration: 10 },
    { id: 3, trackName: 'Song', artistName: 'Video • A', syncedLyrics: '[00:01.00] We sail the silver sea\n[00:05.00] Nobody cares', duration: 10 },
    { id: 4, trackName: 'Song', artistName: 'A', plainLyrics: '', instrumental: true }] });
  const list = await find('a song');
  assert.deepStrictEqual(list.map((x) => `${x.title}/${x.artist}`), ['Other/B', 'Song/A', 'Song/A']);
  const best = rank(list, say('we sale the silva sea nobody cares'), 10);
  assert.deepStrictEqual(best.map((x) => x.id), [2, 1]);
  assert.strictEqual(rankByName(list, 'a song')[0].title, 'Song');
});
