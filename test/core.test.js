// Reading, grouping, matching, writing. Run: npm test
import test from 'node:test';
import assert from 'node:assert';
import * as core from '../src/core.js';
import { convert } from '../src/rows.js';
const S = { ...core, convert };

test('core', () => {

function wordSrt(words) {
  const t = (x) => {
    const ms = Math.round(x * 1000);
    return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map((v) => String(v).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
  };
  return words.map(([w, s, e], i) => `${i + 1}\n${t(s)} --> ${t(e)}\n${w}\n`).join('\n');
}

// Timestamp format
assert.strictEqual(S.formatStamp(5.38, 2), '[00:05.38]');
assert.strictEqual(S.formatStamp(59.999, 2), '[01:00.00]');
assert.strictEqual(S.formatStamp(75.5, 3), '[01:15.500]');

// Word-by-word grouping: pause + capital letter starts a line, "-trick" is glued on
const srt = wordSrt([
  ['the', 0.5, 0.7], ['tide', 0.7, 1.0], ['is', 1.0, 1.2], ['turning,', 1.2, 1.6],
  ['And', 2.4, 2.6], ['I\'m', 2.6, 2.8], ['a', 2.8, 2.9], ['one', 2.9, 3.1], ['-trick', 3.1, 3.4], ['pony', 3.4, 3.8],
]);
assert.strictEqual(S.convert(srt, { wordTimes: false }), '[00:00.50] The tide is turning\n[00:02.40] And I\'m a one-trick pony\n');

// Default output: every word carries its time (enhanced LRC); the first word repeats the line stamp
assert.strictEqual(S.convert(srt, {}),
  '[00:00.50] <00:00.50>The <00:00.700>tide <00:01.000>is <00:01.200>turning\n' +
  '[00:02.40] <00:02.40>And <00:02.600>I\'m <00:02.800>a <00:02.900>one-trick <00:03.400>pony\n');

// Enhanced LRC in → same file out (line breaks, words and times kept)
const lrc = '[00:27.31] <00:27.31>Harbour <00:27.823>lights, <00:28.099>humming\n[00:30.82] <00:30.82>And <00:31.260>every <00:31.400>boat\n';
assert.strictEqual(S.convert(lrc, {}), lrc);
// Plain LRC in keeps its lines
assert.strictEqual(S.convert('[00:01.00] first line here\n[00:04.50] second line\n', { wordTimes: false }), '[00:01.00] First line here\n[00:04.50] Second line\n');

// Phrase-level SRT keeps one line per subtitle, with HTML tags and CRLF handled
const phrase = '1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>First line</i>\r\nwrapped\r\n\r\n2\r\n00:00:04,250 --> 00:00:06,000\r\nSecond line\r\n';
assert.strictEqual(S.convert(phrase, { wordTimes: false }), '[00:01.00] First line wrapped\n[00:04.25] Second line\n');

// Lyric matching fixes misheard words and keeps timing
const heard = S.buildTokens(S.parseSubtitles(wordSrt([
  ['we', 1, 1.2], ['sale', 1.2, 1.5], ['the', 1.5, 1.7], ['silva', 1.7, 2.1], ['sea', 2.1, 2.5],
  ['nobody', 3, 3.4], ['cares', 3.4, 3.8],
])), 'word');
const lyrics = S.parseLyrics('[Chorus]\nWe sail the silver sea\nNobody cares');
const aligned = S.alignLyrics(heard, lyrics);
assert.deepStrictEqual(aligned.lines.map((l) => Math.round(l.start * 100) / 100), [1, 3]);
const fixes = S.lyricFixes(heard, lyrics);
assert.strictEqual(fixes.texts[1], 'sail');
assert.strictEqual(fixes.texts[3], 'silver');

// A whole unheard verse doesn't push out the lines that were heard
const w = (t, s) => ({ text: t, start: s, end: s + 0.3 });
const gap = S.alignLyrics([w('alpha', 10), w('beta', 10.4), w('omega', 30), w('psi', 30.4)],
  ['alpha beta', 'one two three four five six', 'seven eight', 'omega psi']);
assert.deepStrictEqual(gap.lines.map((l) => l.source), ['heard', 'guess', 'guess', 'heard']);
assert.ok(gap.lines[1].start > 10.4 && gap.lines[2].start < 30);

// Synced (LRC) lyrics fill unheard lines, shifted to the recording's clock
const syn = S.parseSynced('[00:10.00] alpha beta gamma\n[00:14.00] delta epsilon\n[00:20.00] zeta eta theta\n[00:25.00] iota kappa\n[00:30.00]\n[00:31.00] lambda mu');
assert.deepStrictEqual(syn.times, [10, 14, 20, 25, 31]);
const filled = S.alignLyrics([w('alpha', 12), w('beta', 12.4), w('gamma', 12.8), w('delta', 16), w('epsilon', 16.4), w('iota', 27), w('kappa', 27.4)], syn.lines, syn.times);
assert.deepStrictEqual(filled.lines.map((l) => l.source), ['heard', 'heard', 'lrclib', 'heard', 'lrclib']);
assert.strictEqual(filled.lines[2].start, 22);
assert.strictEqual(filled.lines[4].wordTimes.length, 2);

// A first word latched onto a stray sound seconds before the rest of the line is re-timed
const stray = S.alignLyrics([w('i', 1), w('can', 5), w('hear', 5.3), w('the', 5.6), w('bombs', 5.9)], ['I can hear the bombs']);
assert.ok(stray.lines[0].start > 4 && stray.lines[0].wordTimes[0].start > 4, 'stray first word re-timed');

// The fixer swaps words, never whole lines: a fully garbled line stays as heard
const garbled = S.buildTokens(S.parseSubtitles(wordSrt([
  ['we', 1, 1.2], ['sail', 1.2, 1.5], ['the', 1.5, 1.7], ['silver', 1.7, 2.1], ['sea', 2.1, 2.5],
  ['potato', 3, 3.3], ['umbrella', 3.3, 3.7], ['xylophone', 3.7, 4.1], ['quartz', 4.1, 4.4],
  ['nobody', 5, 5.4], ['cares', 5.4, 5.8],
])), 'word');
const gl = S.parseLyrics('We sail the silver sea\nHolding on to every word\nNobody cares');
const gf = S.lyricFixes(garbled, gl);
[5, 6, 7, 8].forEach((i) => assert.strictEqual(gf.texts[i], undefined, 'garbled word ' + i + ' left alone'));
assert.strictEqual(gf.texts[0], 'We');   // heard words still take the lyric's spelling

// Censoring: whole curse words only, punctuation kept, two styles
assert.strictEqual(S.censorWord('shit,', 'partial'), 's**t,');
assert.strictEqual(S.censorWord("Fuckin'", 'partial'), "F****n'");
assert.strictEqual(S.censorWord('bullshit!', 'full'), '********!');
['class', 'assassin', 'passion', 'Scunthorpe', 'cockpit', 'peacock', 'glass'].forEach((w) => assert.strictEqual(S.censorWord(w, 'partial'), w, w));
const cursed = wordSrt([['nobody', 1, 1.3], ['gives', 1.3, 1.6], ['a', 1.6, 1.7], ['shit', 1.7, 2.1]]);
assert.strictEqual(S.convert(cursed, { censor: true }), '[00:01.00] <00:01.00>Nobody <00:01.300>gives <00:01.600>a <00:01.700>s**t\n');
assert.strictEqual(S.convert(cursed, { censor: true, censorStyle: 'full', wordTimes: false }), '[00:01.00] Nobody gives a ****\n');
assert.strictEqual(S.convert(cursed, {}), '[00:01.00] <00:01.00>Nobody <00:01.300>gives <00:01.600>a <00:01.700>shit\n');

// SRT output
assert.strictEqual(S.toSrt([{ start: 1, end: 2.5, text: 'a' }, { start: 2, end: 3, text: 'b' }]),
  '1\n00:00:01,000 --> 00:00:02,000\na\n\n2\n00:00:02,000 --> 00:00:03,000\nb\n');

});
