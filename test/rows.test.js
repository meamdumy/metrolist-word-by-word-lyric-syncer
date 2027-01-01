// The editable sheet: every edit returns new rows and keeps the other words' times.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../src/rows.js';
import { buildTokens, parseSubtitles, lyricFixes, alignLyrics, setCensorWords, censorWord, DEFAULTS } from '../src/core.js';

const row = (text, start, step = 0.5, extra = {}) => ({ id: R.newId(), src: 'heard', conf: 1, ...extra, w: text.split(' ').map((t, i) => ({ t, s: start + i * step, e: start + i * step + step * 0.9 })) });
const texts = (rows) => rows.map(R.plainText);
const starts = (rows) => rows.map((r) => r.w.map((w) => Math.round(w.s * 1000) / 1000));

test('split and join are opposites and never touch the input', () => {
  const rows = [row('one two three four', 1), row('five six', 4)], copy = JSON.stringify(rows);
  const split = R.splitRow(rows, 0, 2);
  assert.deepStrictEqual(texts(split), ['one two', 'three four', 'five six']);
  assert.deepStrictEqual(texts(R.joinRow(split, 1)), texts(rows));
  assert.strictEqual(JSON.stringify(rows), copy);
  assert.strictEqual(R.splitRow(rows, 0, 0), rows);
  assert.strictEqual(R.joinRow(rows, 0), rows);
});

test('word edits', () => {
  const rows = [row('we sale home', 1)];
  assert.deepStrictEqual(texts(R.setWordText(rows, 0, 1, 'sail')), ['we sail home']);
  const two = R.setWordText(rows, 0, 1, 'set sail');
  assert.deepStrictEqual(texts(two), ['we set sail home']);
  assert.ok(two[0].w[2].s > two[0].w[1].s && two[0].w[2].s < two[0].w[3].s);
  assert.deepStrictEqual(texts(R.removeWord(rows, 0, 1)), ['we home']);
  assert.deepStrictEqual(R.removeWord([row('solo', 1)], 0, 0), []);
});

test('a word cannot be moved past its neighbours', () => {
  const rows = [row('a b c', 1)];
  assert.deepStrictEqual(starts(R.setWordStart(rows, 0, 1, 1.7)), [[1, 1.7, 2]]);
  assert.deepStrictEqual(starts(R.setWordStart(rows, 0, 1, 9)), [[1, 1.99, 2]]);
  assert.deepStrictEqual(starts(R.setWordStart(rows, 0, 1, 0)), [[1, 1.01, 2]]);
  assert.deepStrictEqual(starts(R.setWordStart(rows, 0, 2, 5)), [[1, 1.5, 5]]);
});

test('moving lines', () => {
  const rows = [row('a b', 1), row('c d', 3), row('e f', 5)];
  assert.deepStrictEqual(starts(R.setRowStart(rows, 1, 3.25)), [[1, 1.5], [3.25, 3.75], [5, 5.5]]);
  assert.deepStrictEqual(starts(R.shiftRows(rows, 1, 1, true)), [[1, 1.5], [4, 4.5], [6, 6.5]]);
  assert.deepStrictEqual(starts(R.shiftRows(rows, 0, -9, false))[0], [0, 0.5]);   // never before zero
});

test('retyping a line keeps the times of words that stay', () => {
  const rows = [row('the harbor lights are low', 10)];
  const out = R.setRowText(rows, 0, 'The harbour lights are humming low');
  assert.deepStrictEqual(texts(out), ['The harbour lights are humming low']);
  const s = starts(out)[0];
  assert.deepStrictEqual([s[0], s[1], s[2], s[3], s[5]], [10, 10.5, 11, 11.5, 12]);
  assert.ok(s[4] > 11.5 && s[4] <= 12);
  assert.strictEqual(R.setRowText(rows, 0, 'the harbor lights are low'), rows);
  assert.deepStrictEqual(R.setRowText(rows, 0, '  '), []);
  for (let i = 1; i < s.length; i++) assert.ok(s[i] >= s[i - 1]);
  assert.deepStrictEqual(texts(R.setRowText([row('b', 0)], 0, 'a b c')), ['a b c']);
});

test('changing the line rules keeps fixed words', () => {
  const words = ['we', 'sale', 'the', 'sea', 'nobody', 'cares'].map((text, i) => ({ text, start: i * 0.5 + (i > 3 ? 1 : 0), end: i * 0.5 + 0.45 + (i > 3 ? 1 : 0), i }));
  const a = R.rowsFromTokens(words, 'word', { ...DEFAULTS, gap: 0.5 });
  assert.deepStrictEqual(texts(a), ['we sale the sea', 'nobody cares']);
  const fixed = R.removeWord(R.setWordText(a, 0, 1, 'sail'), 1, 1);
  assert.deepStrictEqual(texts(R.rowsFromTokens(words, 'word', { ...DEFAULTS, gap: 2 }, fixed)), ['we sail the sea nobody']);
});

test('misheard words are fixed in place', () => {
  const rows = [row('we sale the silva sea', 1), row('nobody cares', 5)];
  const fx = lyricFixes(R.heardWords(rows), ['We sail the silver sea', 'Nobody cares']);
  const out = R.applyFixes(rows, fx.texts);
  assert.deepStrictEqual(texts(out), ['We sail the silver sea', 'Nobody cares']);
  assert.deepStrictEqual(starts(out), starts(rows));
});

test('problems: guesses, unsure lines and lines out of order, until the user says ok', () => {
  const rows = [row('a b', 1), row('c d', 3, 0.5, { src: 'guess' }), row('e f', 2, 0.5), row('g h', 6, 0.5, { conf: 0.3 })];
  assert.deepStrictEqual(R.problems(rows).map((p) => p.why), ['guess', 'order', 'unsure']);
  assert.deepStrictEqual(R.problems(R.markOk(rows, 1)).map((p) => p.why), ['order', 'unsure']);
});

test('aligner: takes found lines, keeps hand-timed ones, never overlaps', async () => {
  const rows = [row('one two', 10), row('three four', 12, 0.5, { hand: true }), row('five six seven', 14), row('eight nine', 14.6)];
  const calls = [];
  const res = await R.alignRows(rows, 60, async (win) => {
    calls.push(win.map((w) => w.text));
    return win.map((w, i) => (!w.text || i === 2 ? null : w.text.split(' ').map((text, k) => ({ text, start: rows[i].w[0].s + 0.2 + k * 0.3, end: rows[i].w[0].s + 0.4 + k * 0.3, score: 0.9 }))));
  });
  assert.strictEqual(calls[0][1], '', 'a hand-timed line is not searched for');
  assert.deepStrictEqual(starts(res.rows)[0], [10.2, 10.5]);
  assert.deepStrictEqual(starts(res.rows)[1], [12, 12.5]);
  assert.strictEqual(res.rows[0].src, 'aligned');
  for (let i = 1; i < res.rows.length; i++) { const a = res.rows[i - 1].w; assert.ok(a[a.length - 1].s < R.startOf(res.rows[i]), 'line ' + i); }
});

test('aligner: a line stuck on the wrong spot is dropped, not its neighbours', async () => {
  const rows = [row('aa bb', 10), row('cc dd', 12), row('ee ff', 14), row('gg hh', 16)];
  const at = [10, 15.5, 14, 16];
  const res = await R.alignRows(rows, 60, async (win) => win.map((w, i) => (w.text ? w.text.split(' ').map((text, k) => ({ text, start: at[i] + k * 0.3, end: at[i] + k * 0.3 + 0.2, score: 0.8 })) : null)));
  assert.deepStrictEqual(res.rows.map((r) => r.src), ['aligned', 'heard', 'aligned', 'aligned']);
});

test('every format', () => {
  const rows = [row('hello big', 1), row('world & <you>', 3)], info = { title: 'A & B', artist: 'C', length: 65 };
  const w = (f, s = {}) => R.write(f, rows, { ...DEFAULTS, ...s }, 0, info);
  assert.strictEqual(w('words'), '[00:01.00] <00:01.00>Hello <00:01.500>big\n[00:03.00] <00:03.00>World <00:03.500>& <00:04.000><you>\n');
  assert.strictEqual(w('lines', { tags: true }), '[ti:A & B]\n[ar:C]\n[length:01:05.00]\n[00:01.00] Hello big\n[00:03.00] World & <you>\n');
  assert.ok(w('srtw').startsWith('1\n00:00:01,000 --> 00:00:01,450\nHello\n'));
  assert.ok(w('vtt').includes('00:00:01.000 --> 00:00:01.950\nHello <00:00:01.500>big'));
  assert.ok(w('ttml').includes('<span begin="00:00:03.500" end="00:00:03.950">&amp;</span>') && w('ttml').includes('&lt;you&gt;'));
  assert.ok(w('ass').includes('{\\kf50}Hello {\\kf45}big'));
  assert.strictEqual(w('plain'), 'Hello big\nWorld & <you>\n');
  assert.strictEqual(R.write('lines', rows, DEFAULTS, -2), '[00:00.00] Hello big\n[00:01.00] World & <you>\n');
});

test('saved lyrics open again exactly as they were', () => {
  const raw = R.write('words', [row('hello big', 1), row('world again now', 3)], DEFAULTS, 0);
  assert.strictEqual(R.convert(raw), raw);
  assert.deepStrictEqual(R.rowsFromTokens(buildTokens(parseSubtitles(raw), 'cue'), 'cue', DEFAULTS).map((r) => r.src), ['file', 'file']);
});

test('lyrics rows from a match', () => {
  const rows = R.rowsFromAligned(alignLyrics([{ text: 'hello', start: 1, end: 1.3 }, { text: 'wurld', start: 1.4, end: 1.8 }], ['Hello world', 'Not sung']).lines);
  assert.deepStrictEqual(texts(rows), ['Hello world', 'Not sung']);
  assert.deepStrictEqual(rows.map((r) => r.src), ['heard', 'guess']);
});

test('your own censor list', () => {
  setCensorWords(['banana'], ['damn']);
  assert.strictEqual(censorWord('Banana, damn shit'), 'B****a, damn s**t');
  setCensorWords([], []);
  assert.strictEqual(censorWord('banana damn'), 'banana d**n');
});
