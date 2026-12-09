// Spectrums for the EQ display: the average over a whole line, and what is playing right now. Both come out on the
// same log-frequency grid (GRID points from 20 Hz to 20 kHz), smoothed to 1/6 octave, in dB.

export const GRID = 400;
export const FMIN = 20, FMAX = 20000;
export const gridFreq = (i) => FMIN * Math.pow(FMAX / FMIN, i / (GRID - 1));

/** In-place radix-2 FFT (re, im of length 2^k). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti;
        re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Power per FFT bin (linear) onto the grid, averaging 1/6 octave around each point. */
function toGrid(pow, sr) {
  const out = new Float32Array(GRID), hzPerBin = sr / 2 / (pow.length - 1);
  for (let i = 0; i < GRID; i++) {
    const f = gridFreq(i), lo = f * Math.pow(2, -1 / 12), hi = f * Math.pow(2, 1 / 12);
    const a = Math.max(1, Math.floor(lo / hzPerBin));
    let b = Math.min(pow.length - 1, Math.ceil(hi / hzPerBin));
    if (b < a) b = a;
    let s = 0;
    for (let k = a; k <= b; k++) s += pow[k];
    out[i] = 10 * Math.log10(s / (b - a + 1) + 1e-20);
  }
  return out;
}

/** The average spectrum of a recording (dB per grid point), from its louder moments (silence is skipped). */
export function averageSpectrum(x, sr = 48000) {
  const N = 4096, hop = N / 2, win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const frames = [];
  let loudest = 0;
  for (let s = 0; s + N <= Math.max(N, x.length); s += hop) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[s + i] ?? 0; e += v * v; }
    frames.push([s, e]);
    loudest = Math.max(loudest, e);
  }
  const pow = new Float64Array(N / 2 + 1), re = new Float64Array(N), im = new Float64Array(N);
  let used = 0;
  for (const [s, e] of frames) {
    if (e < loudest * 1e-4) continue; // more than 40 dB below the loudest moment
    for (let i = 0; i < N; i++) { re[i] = (x[s + i] ?? 0) * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) pow[k] += (re[k] * re[k] + im[k] * im[k]) * 4 / (N * N);
    used++;
  }
  if (!used) return null;
  for (let k = 0; k <= N / 2; k++) pow[k] /= used;
  return toGrid(pow, sr);
}

let liveBuf = null;
/** What an AnalyserNode hears now, on the grid. */
export function liveSpectrum(an) {
  if (!an) return null;
  const n = an.frequencyBinCount;
  if (liveBuf?.length !== n) liveBuf = new Float32Array(n);
  an.getFloatFrequencyData(liveBuf);
  const pow = new Float64Array(n);
  for (let k = 0; k < n; k++) pow[k] = Math.pow(10, liveBuf[k] / 10);
  return toGrid(pow, an.context.sampleRate);
}
