/* The sample: original lines, with a small tune made on the spot, one note per word, so the timing can be heard. */
import { rowsFromTokens } from '../rows.js';
import { makeDoc } from './store.js';

const LINES = [
  [0.6, 'the harbour lights are humming low tonight,'], [5.0, 'and every boat is drifting home'], [8.8, 'I count the waves, I count the stars'],
  [12.6, "Nobody's waiting on the shore"], [16.2, 'so let the tide roll in slow-motion'], [20.4, "We're almost home, we're almost home"],
];
export function sampleCues() {
  const cues = [];
  LINES.forEach(([from, line], li) => {
    let t = from;
    line.split(' ').forEach((text, i) => {
      if (li === 2 && i === 4) t += 0.25;
      const d = 0.22 + text.replace(/\W/g, '').length * 0.045;
      cues.push({ start: t, end: t + d, text }); t += d + 0.02;
    });
  });
  return cues;
}
export const sampleDoc = () => makeDoc({ id: 'sample', title: 'Harbour Lights', artist: 'The sample', cues: sampleCues(), kind: 'word', length: 24.5, sample: true });
export const demoRows = () => rowsFromTokens(sampleCues().map((c, i) => ({ ...c, i })), 'word', { gap: 0.5, capitalBreak: true, maxChars: 60 });

const NOTE = (n) => 220 * 2 ** (n / 12), TUNE = [[7, 7, 9, 12, 9, 7, 4], [5, 5, 7, 9, 7, 5], [12, 12, 9, 12, 9, 7, 9, 7], [4, 5, 7, 9, 7], [5, 9, 12, 9, 7, 5, 7], [9, 7, 12, 9, 7, 4]];
const CHORD = [[-12, -5, 4], [-7, 0, 5], [-8, -3, 4], [-10, -5, 2], [-7, 0, 5], [-12, -5, 4]];
export async function tune(doc) {
  const rate = 24000, Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext, c = new Ctx(1, Math.ceil(24.5 * rate), rate), out = c.createGain();
  out.gain.value = .5; out.connect(c.destination);
  const note = (f, at, long, loud, type) => {
    const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = f; o.connect(g); g.connect(out);
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(loud, at + .012); g.gain.exponentialRampToValueAtTime(.0008, at + long); o.start(at); o.stop(at + long + .02);
  };
  let n = 0;
  LINES.forEach(([from], li) => CHORD[li].forEach((k, i) => note(NOTE(k), from - .1 + i * .03, 4.4, .13, 'triangle')));
  let li = 0;
  doc.cues.forEach((cue) => {
    if (li + 1 < LINES.length && cue.start >= LINES[li + 1][0] - .01) { li++; n = 0; }
    const f = NOTE(TUNE[li][n++ % TUNE[li].length]); note(f, cue.start, Math.max(.35, cue.end - cue.start + .25), .34, 'triangle'); note(f * 2, cue.start, .22, .07, 'sine');
  });
  return wav((await c.startRendering()).getChannelData(0), rate);
}
function wav(x, rate) {
  const b = new DataView(new ArrayBuffer(44 + x.length * 2)), s = (o, t) => [...t].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + x.length * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return new Blob([b.buffer], { type: 'audio/wav' });
}
