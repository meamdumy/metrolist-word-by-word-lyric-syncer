/* Whisper Lyric Fetcher: the last step of Demucs, done here instead of inside the model.
 *
 * The exported model rebuilds sound from its spectrogram with 680 unrolled copy operations (16,384 of its 24,917
 * steps). Run on a processor, onnxruntime pre-computes an index table for every one of them, passes the 4 GB a
 * browser engine can address, and fails, however much memory the device has. So that part is cut off the model when
 * it's loaded, and the same inverse STFT (n_fft 4096, hop 1024, Hann, normalized) runs here in a few milliseconds. */
import { readVarint, varint, fields, concat, lenField } from './onnx-patch.js';
import { makeFFT } from './stft.js';

export const SPEC = '/Pad_2_output_0', TIME = '/Add_4_output_0';      // the spectrogram branch and the waveform branch
const text = new TextDecoder(), utf8 = (s) => new TextEncoder().encode(s);

/** Keep only what leads to the two branches, and make them the outputs. */
export function cutRebuild(bytes) {
  const top = fields(bytes, 0, bytes.length), gf = top.find((f) => f.field === 7), graph = fields(bytes, gf.dataStart, gf.dataEnd);
  const nodes = graph.filter((f) => f.field === 1).map((f) => {
    const n = { f, in: [], out: [] };
    for (const x of fields(bytes, f.dataStart, f.dataEnd)) if (x.field === 1 || x.field === 2) n[x.field === 1 ? 'in' : 'out'].push(text.decode(bytes.subarray(x.dataStart, x.dataEnd)));
    return n;
  });
  const need = new Set([SPEC, TIME]), keep = new Set();
  for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].out.some((o) => need.has(o))) { keep.add(nodes[i].f); nodes[i].in.forEach((x) => need.add(x)); }
  if (![SPEC, TIME].every((o) => nodes.some((n) => n.out.includes(o)))) throw new Error('This isn’t the Demucs model that was expected.');
  // ValueInfoProto {name = 1, type = 2 {tensor_type = 1 {elem_type = 1: FLOAT}}}; the shape is left open.
  const output = (name) => lenField(12, concat([...lenField(1, utf8(name)), ...lenField(2, concat(lenField(1, Uint8Array.of(8, 1))))]));
  const parts = [];
  for (const f of graph) {
    if (f.field === 12 || f.field === 13 || (f.field === 1 && !keep.has(f))) continue;              // old outputs, shape notes, cut steps
    if (f.field === 5) {                                                                              // weights only the cut steps used
      const n = fields(bytes, f.dataStart, f.dataEnd).find((x) => x.field === 8); if (n && !need.has(text.decode(bytes.subarray(n.dataStart, n.dataEnd)))) continue;
    }
    parts.push(bytes.subarray(f.start, f.end));
  }
  parts.push(...output(SPEC), ...output(TIME));
  const g = concat(parts), out = [];
  for (const f of top) if (f === gf) out.push(...lenField(7, g)); else out.push(bytes.subarray(f.start, f.end));
  return { bytes: concat(out), kept: keep.size, of: nodes.length };
}

const N = 4096, HOP = 1024, BINS = N / 2 + 1, PAD = 1536 + N / 2;    // Demucs pads by 1536, the centred STFT by half a window
let fft = null, hann = null;
/** Both channels of one source: spec = [2 channels][re, im][BINS][frames] → two waveforms of `length`. */
export function rebuild(spec, frames, length) {
  if (!fft) { fft = makeFFT(N); hann = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); }
  const total = N + HOP * (frames - 1), L = new Float32Array(total), R = new Float32Array(total), W = new Float32Array(total), re = new Float64Array(N), im = new Float64Array(N), plane = BINS * frames, scale = 1 / Math.sqrt(N);
  for (let t = 0; t < frames; t++) {
    // Two real signals in one complex transform: left + i·right. The inverse is the forward one with re and im swapped.
    for (let k = 0; k < BINS; k++) {
      const o = k * frames + t, edge = k === 0 || k === N / 2;
      const a = spec[o], b = edge ? 0 : spec[plane + o], c = spec[2 * plane + o], d = edge ? 0 : spec[3 * plane + o];
      re[k] = a - d; im[k] = b + c; if (!edge) { re[N - k] = a + d; im[N - k] = c - b; }
    }
    fft(im, re);
    for (let i = 0, p = t * HOP; i < N; i++, p++) { const w = hann[i]; L[p] += re[i] * w * scale; R[p] += im[i] * w * scale; W[p] += w * w; }
  }
  const l = new Float32Array(length), r = new Float32Array(length);
  for (let i = 0; i < length; i++) { const w = W[i + PAD] > 1e-11 ? W[i + PAD] : 1; l[i] = L[i + PAD] / w; r[i] = R[i + PAD] / w; }
  return [l, r];
}
