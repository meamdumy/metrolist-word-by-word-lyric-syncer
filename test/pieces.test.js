// Cutting songs into pieces and joining them again.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { cut, findJoin, Joiner, Track, PIECE } from '../src/app/pieces.js';
const load = (n) => new Blob([fs.readFileSync(new URL(`./sound/${n}`, import.meta.url))]);
const bytes = async (ps) => Buffer.concat(await Promise.all(ps.map(async (p) => Buffer.from(await p.blob.arrayBuffer()))));
const ref = fs.readFileSync(new URL('./sound/ref.aac', import.meta.url));
// ffmpeg's ADTS headers differ from ours only in the "MPEG-2/4" and buffer bits; the sound itself must be identical.
const sound = (b) => { const out = []; for (let o = 0; o < b.length;) { const n = ((b[o + 3] & 3) << 11) | (b[o + 4] << 3) | (b[o + 5] >> 5); out.push(b.subarray(o + 7, o + n)); o += n; } return Buffer.concat(out); };

for (const f of ['plain.m4a', 'dash.m4a']) test(`${f}: the pieces hold every byte of the sound, once`, async () => {
  const ps = await cut(load(f), { size: 8000, lead: 0 });
  assert.ok(ps.length >= 4, `${ps.length} pieces`);
  assert.ok(sound(await bytes(ps)).equals(sound(ref)));
  assert.ok(Math.abs(ps.reduce((n, p) => n + p.seconds, 0) - 6.04) < 0.05);
  assert.ok(f === 'dash.m4a' ? ps[0].skip === 0 : ps[0].skip > 0.02 && ps[0].skip < 0.06, 'the start a player leaves out');
});
test('raw aac and mp3', async () => {
  const a = await cut(new Blob([ref]), { size: 8000, lead: 0 }); assert.ok((await bytes(a)).equals(ref));
  const m = await cut(load('tone.mp3'), { size: 8000, lead: 0 }), all = await bytes(m), file = fs.readFileSync(new URL('./sound/tone.mp3', import.meta.url));
  assert.ok(m.length === 3 && file.includes(all), 'mp3 frames, without the tags'); assert.ok(m[0].skip > 0.02 && m[0].skip < 0.05);
});
test('pieces start early, by whole frames', async () => {
  const ps = await cut(load('dash.m4a'), { size: 8000, lead: 0.3 });
  assert.strictEqual(ps[0].lead, 0); for (const p of ps.slice(1)) assert.ok(p.lead >= 0.3 && p.lead < 0.33);
});
test('wav: sample for sample', async () => {
  const n = 44100 * 8, b = Buffer.alloc(44 + n * 4); b.write('RIFF'); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt32LE(176400, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n * 2; i++) b.writeInt16LE((i * 7919) % 30000 - 15000, 44 + i * 2);
  const ps = await cut(new Blob([b]), { size: 400000, lead: 0 }), all = Buffer.concat(await Promise.all(ps.map(async (p) => Buffer.from(await p.blob.arrayBuffer()).subarray(44))));
  assert.ok(ps.length === 3 || ps.length === 4); assert.ok(all.equals(b.subarray(44)));
});
test('other files are left whole, and broken ones too', async () => {
  assert.strictEqual(await cut(new Blob([Buffer.from('OggS' + 'x'.repeat(500))])), null);
  assert.strictEqual(await cut(new Blob([Buffer.from('short')])), null);
  assert.strictEqual(await cut(new Blob([fs.readFileSync(new URL('./sound/plain.m4a', import.meta.url)).subarray(0, 9000)])), null);
  assert.strictEqual(PIECE, 1048576);
});
test('joining finds the exact sample, whatever the decoder added in front', () => {
  const rate = 16000, song = Float32Array.from({ length: rate * 9 }, (_, i) => 0.4 * Math.sin(i * i / 9e6 + i / 9) + 0.1 * Math.sin(i / 3.1)), cuts = [0, 3.1, 6.3, 9], lead = 0.6;
  for (const late of [0, 370, -240]) {
    const j = new Joiner(rate), t = new Track(9, rate);
    for (let k = 0; k < 3; k++) {
      const from = k ? Math.round((cuts[k] - lead) * rate) : 0, real = song.slice(from, Math.round(cuts[k + 1] * rate));
      const x = k === 0 ? real : late >= 0 ? Float32Array.from([...new Float32Array(late), ...real]) : real.slice(-late);      // a decoder that adds or drops samples
      const at = j.add([x], { lead: k ? lead : 0, skip: 0 }); t.put(x.subarray(at.from), at.at);
    }
    const out = t.done(); assert.strictEqual(out.length, song.length, `offset ${late}`);
    assert.ok(out.every((v, i) => Math.abs(v - song[i]) < 1e-6), `offset ${late}`);
  }
  assert.strictEqual(findJoin(new Float32Array(100), new Float32Array(1000), 500, 50), 500, 'silence keeps the expected place');
});
test('a decoder that swallows the first frame does not make the song early', () => {
  const rate = 16000, song = Float32Array.from({ length: rate * 4 }, (_, i) => 0.4 * Math.sin(i * i / 9e6 + i / 9)), gone = 372;
  const j = new Joiner(rate), t = new Track(4, rate), a = song.slice(gone, rate * 2), at = j.add([a], { lead: 0, skip: 0, seconds: 2 }); t.put(a.subarray(at.from), at.at);
  const b = song.slice(Math.round(1.4 * rate) + gone), bt = j.add([b], { lead: 0.6, skip: 0, seconds: 2 }); t.put(b.subarray(bt.from), bt.at);
  const out = t.done(); assert.strictEqual(out.length, song.length); assert.ok(out.every((v, i) => i < gone || Math.abs(v - song[i]) < 1e-6));
});
test('overlapping pieces blend into each other', () => {
  const t = new Track(1, 100); t.put(new Float32Array(60).fill(1), 0); t.blend(new Float32Array(60).fill(1), 40);
  const a = t.done(); assert.strictEqual(a.length, 100); assert.ok(a.every((v) => Math.abs(v - 1) < 1e-6));
});

test('the sound Demucs leaves unfinished is rebuilt as torch would', async () => {
  const { rebuild } = await import('../src/workers/demucs-tail.js'), { makeFFT } = await import('../src/workers/stft.js');
  const N = 4096, H = 1024, len = 20000, pad = 1536 + 2048, frames = Math.ceil((len + 2 * 1536) / H) + 1, B = 2049, fft = makeFFT(N), spec = new Float32Array(4 * B * frames);
  const sig = [(i) => 0.3 * Math.sin(i / 11) + 0.1 * Math.cos(i / 3), (i) => 0.2 * Math.sin(i / 17 + 1)], hann = (i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  for (let c = 0; c < 2; c++) for (let t = 0; t < frames; t++) {
    const re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < N; i++) re[i] = sig[c](t * H + i - pad) * hann(i) / Math.sqrt(N);
    fft(re, im); for (let k = 0; k < B; k++) { spec[(2 * c * B + k) * frames + t] = re[k]; spec[((2 * c + 1) * B + k) * frames + t] = im[k]; }
  }
  const out = rebuild(spec, frames, len); let worst = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < len; i++) worst = Math.max(worst, Math.abs(out[c][i] - sig[c](i)));
  assert.ok(worst < 1e-4, `worst ${worst}`);
});
