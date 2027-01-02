/* Whisper Lyric Fetcher — STFT / inverse STFT matching torch.stft / torch.istft
 * (center=True, reflect padding, periodic Hann window, no normalisation), for the
 * UVR MDX-Net vocal separator. n_fft = 6144 = 3 × 2048, so the FFT is one radix-3 step
 * over three radix-2 FFTs of 2048 points.
 */

export function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  if (1 << levels !== n) throw new Error('FFT size must be a power of two');
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  /** In-place forward complex FFT (e^{-2πikn/N}). */
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, tw = 0; k < half; k++, tw += step) {
          const a = start + k, b = a + half;
          const wr = cos[tw], wi = sin[tw];
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  };
}

export function makeSTFT(nFFT, hop) {
  if (nFFT % 3) throw new Error('n_fft must be 3 × a power of two');
  const M = nFFT / 3, fftM = makeFFT(M), half = nFFT / 2;
  const tc = new Float64Array(nFFT), ts = new Float64Array(nFFT);
  for (let k = 0; k < nFFT; k++) { tc[k] = Math.cos(2 * Math.PI * k / nFFT); ts[k] = -Math.sin(2 * Math.PI * k / nFFT); }
  const win = new Float64Array(nFFT);          // periodic Hann, as torch.hann_window(periodic=True)
  for (let i = 0; i < nFFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nFFT);
  const sr = [new Float64Array(M), new Float64Array(M), new Float64Array(M)];
  const si = [new Float64Array(M), new Float64Array(M), new Float64Array(M)];

  /** Full complex DFT of length nFFT (input re/im), writing bins [0, kMax) to outR/outI. */
  function dft(inR, inI, outR, outI, kMax) {
    for (let r = 0; r < 3; r++) {
      const a = sr[r], b = si[r];
      for (let m = 0; m < M; m++) { a[m] = inR[3 * m + r]; b[m] = inI ? inI[3 * m + r] : 0; }
      fftM(a, b);
    }
    for (let k = 0; k < kMax; k++) {
      const km = k % M, k2 = (2 * k) % nFFT;
      outR[k] = sr[0][km] + sr[1][km] * tc[k] - si[1][km] * ts[k] + sr[2][km] * tc[k2] - si[2][km] * ts[k2];
      outI[k] = si[0][km] + sr[1][km] * ts[k] + si[1][km] * tc[k] + sr[2][km] * ts[k2] + si[2][km] * tc[k2];
    }
  }

  const frameR = new Float64Array(nFFT), binR = new Float64Array(nFFT), binI = new Float64Array(nFFT);

  /**
   * STFT of a real signal x. Returns {re, im} as Float32Array[nBins * frames] laid out [bin][frame],
   * keeping bins [0, nBins). frames = 1 + floor(len / hop).
   */
  function stft(x, nBins) {
    const len = x.length, frames = 1 + Math.floor(len / hop);
    const re = new Float32Array(nBins * frames), im = new Float32Array(nBins * frames);
    for (let t = 0; t < frames; t++) {
      const off = t * hop - half;                // position in x of frame sample 0 (reflect-padded)
      for (let n = 0; n < nFFT; n++) {
        let p = off + n;
        if (p < 0) p = -p; else if (p >= len) p = 2 * (len - 1) - p;
        frameR[n] = (p >= 0 && p < len ? x[p] : 0) * win[n];
      }
      dft(frameR, null, binR, binI, nBins);
      for (let k = 0; k < nBins; k++) { re[k * frames + t] = binR[k]; im[k * frames + t] = binI[k]; }
    }
    return { re, im, frames };
  }

  const fullR = new Float64Array(nFFT), fullI = new Float64Array(nFFT), outR = new Float64Array(nFFT), outI = new Float64Array(nFFT);

  /**
   * Inverse STFT from bins [0, nBinsGiven) (missing upper bins are zero), laid out [bin][frame].
   * Returns a Float32Array of length hop * (frames - 1), like torch.istft(center=True).
   */
  function istft(re, im, nBinsGiven, frames) {
    const total = nFFT + hop * (frames - 1);
    const buf = new Float64Array(total), env = new Float64Array(total);
    const nyq = nFFT / 2;
    for (let t = 0; t < frames; t++) {
      fullR.fill(0); fullI.fill(0);
      for (let k = 0; k <= nyq; k++) {
        const r = k < nBinsGiven ? re[k * frames + t] : 0;
        const i = k < nBinsGiven ? im[k * frames + t] : 0;
        fullR[k] = r; fullI[k] = (k === 0 || k === nyq) ? 0 : i;   // irfft ignores imag of DC / Nyquist
        if (k > 0 && k < nyq) { fullR[nFFT - k] = r; fullI[nFFT - k] = -i; }
      }
      // ifft(X) = conj(fft(conj(X))) / N; output is real.
      for (let k = 0; k < nFFT; k++) fullI[k] = -fullI[k];
      dft(fullR, fullI, outR, outI, nFFT);
      const o = t * hop;
      for (let n = 0; n < nFFT; n++) {
        buf[o + n] += (outR[n] / nFFT) * win[n];
        env[o + n] += win[n] * win[n];
      }
    }
    const len = hop * (frames - 1), out = new Float32Array(len);
    for (let n = 0; n < len; n++) {
      const e = env[n + half];
      out[n] = e > 1e-11 ? buf[n + half] / e : 0;
    }
    return out;
  }

  return { stft, istft };
}
