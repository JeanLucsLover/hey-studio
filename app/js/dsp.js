// Nintendo DSP-ADPCM encoder (mono; 14 samples per 8-byte frame), ported from the Navi mod's Python pipeline.
// Frame: 1 byte (coefficient pair index << 4 | scale), then 14 signed 4-bit residuals.
// Decoding: s = ((r << scale) << 11) + 1024 + c1*h1 + c2*h2 >> 11, clamped to 16 bits.

const rint = (x) => { // round half to even, like numpy.rint
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
};
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** Per-frame least-squares 2-tap predictors and frame energies. */
function lpcFrames(x) {
  const nf = Math.ceil(x.length / 14);
  const xp = new Float64Array(nf * 14 + 2);
  xp.set(x, 2);
  const A = new Float64Array(nf * 2), E = new Float64Array(nf);
  for (let f = 0; f < nf; f++) {
    let r11 = 0, r12 = 0, r22 = 0, b1 = 0, b2 = 0, e = 0;
    for (let k = 0; k < 14; k++) {
      const y = xp[f * 14 + k + 2], h1 = xp[f * 14 + k + 1], h2 = xp[f * 14 + k];
      r11 += h1 * h1; r12 += h1 * h2; r22 += h2 * h2; b1 += h1 * y; b2 += h2 * y; e += y * y;
    }
    const reg = 1e-3 * (1 + e);
    r11 += reg; r22 += reg;
    const det = r11 * r22 - r12 * r12;
    A[2 * f] = (b1 * r22 - b2 * r12) / det;
    A[2 * f + 1] = (r11 * b2 - r12 * b1) / det;
    E[f] = e;
  }
  return { A, E, xp, nf };
}

/**
 * Choose 8 predictor pairs for a signal (k-means over the frames' own predictors), starting from `init`
 * (the original file's coefficients). x: Float64Array in 16-bit sample units.
 * @returns {Int16Array} 16 coefficients
 */
export function designCoefs(x, init, iters = 6) {
  const { A, E, xp, nf } = lpcFrames(x);
  const C = new Float64Array(16);
  for (let i = 0; i < 16; i++) C[i] = init[i] / 2048;
  const lab = new Int8Array(nf);
  for (let it = 0; it < iters; it++) {
    for (let f = 0; f < nf; f++) {
      let best = 0, bestErr = Infinity;
      for (let k = 0; k < 8; k++) {
        const c1 = C[2 * k], c2 = C[2 * k + 1];
        let err = 0;
        for (let j = 0; j < 14; j++) {
          const p = f * 14 + j;
          const r = xp[p + 2] - (xp[p + 1] * c1 + xp[p] * c2);
          err += r * r;
        }
        if (err < bestErr) { bestErr = err; best = k; }
      }
      lab[f] = best;
    }
    for (let k = 0; k < 8; k++) {
      let n = 0, s1 = 0, s2 = 0, sw = 0;
      for (let f = 0; f < nf; f++) {
        if (lab[f] !== k) continue;
        const w = Math.sqrt(E[f]) + 1;
        n++; s1 += A[2 * f] * w; s2 += A[2 * f + 1] * w; sw += w;
      }
      if (n >= 3) { C[2 * k] = s1 / sw; C[2 * k + 1] = s2 / sw; }
    }
  }
  const out = new Int16Array(16);
  for (let i = 0; i < 16; i++) out[i] = clamp(rint(C[i] * 2048), -32768, 32767);
  return out;
}

/**
 * Encode samples (16-bit units, any float) with the given coefficients. For each frame, every coefficient pair
 * and scale is tried and the one with the least error kept.
 * @returns {Uint8Array} ceil(n / 14) * 8 bytes
 */
export function encodeDsp(x, coefs, smax = 12) {
  const nf = Math.ceil(x.length / 14);
  const s = new Float64Array(nf * 14);
  for (let i = 0; i < x.length; i++) s[i] = clamp(rint(x[i]), -32768, 32767);
  const out = new Uint8Array(nf * 8);
  const q = new Int8Array(14), bestQ = new Int8Array(14);
  let h1 = 0, h2 = 0;
  for (let f = 0; f < nf; f++) {
    let bestErr = Infinity, bestC = 0, bestS = 0, bh1 = 0, bh2 = 0;
    for (let ci = 0; ci < 8; ci++) {
      const c1 = coefs[2 * ci], c2 = coefs[2 * ci + 1];
      for (let si = 0; si <= smax; si++) {
        const sh = 1 << si;
        let a1 = h1, a2 = h2, err = 0;
        for (let k = 0; k < 14; k++) {
          const xv = s[f * 14 + k];
          const pred = Math.floor((1024 + c1 * a1 + c2 * a2) / 2048);
          const qq = clamp(rint((xv - pred) / sh), -8, 7);
          const dec = clamp(pred + qq * sh, -32768, 32767);
          err += (xv - dec) * (xv - dec);
          q[k] = qq;
          a2 = a1;
          a1 = dec;
        }
        if (err < bestErr) {
          bestErr = err; bestC = ci; bestS = si; bh1 = a1; bh2 = a2;
          bestQ.set(q);
        }
      }
    }
    const o = f * 8;
    out[o] = (bestC << 4) | bestS;
    for (let k = 0; k < 14; k++) out[o + 1 + (k >> 1)] |= k & 1 ? bestQ[k] & 15 : (bestQ[k] & 15) << 4;
    h1 = bh1;
    h2 = bh2;
  }
  return out;
}
