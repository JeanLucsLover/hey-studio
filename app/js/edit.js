// Editing a take (from Navi Studio's Recorder). All functions return new arrays; times are in samples.

/** Short linear fade at both ends, in place. */
export function fade(f32, sr, ms = 3) {
  const n = Math.min(Math.round((sr * ms) / 1000), f32.length >> 1);
  for (let i = 0; i < n; i++) {
    const g = i / n;
    f32[i] *= g;
    f32[f32.length - 1 - i] *= g;
  }
  return f32;
}

/**
 * Auto-trim's settings (the ⚙ next to the Record tab's Auto-trim button):
 * ends: 'both' | 'start' | 'end' (which ends to trim); pre / post: ms kept before the first and after the last sound;
 * gap: ms after the last word within which a further sound still counts as part of the line (a final "t");
 * tailDb: how far above the room noise the fading tail must be to count as sound (lower keeps more);
 * fade: ms of fade-out at the end.
 */
export const TRIM_DEFAULTS = Object.freeze({ ends: 'both', pre: 50, post: 120, gap: 150, tailDb: 8, fade: 40 });

/**
 * Where auto-trim would cut, as [start, end] in samples. The room-noise floor is measured from the quietest 5 ms
 * windows. The start is the first stretch of about 30 ms that rises clearly above it, less `pre`. The end is more
 * forgiving, because that's where the quiet parts of a line are: after the last such stretch it keeps any sound that
 * follows within `gap` (a final "t" or "k", a soft ending), then the whole fading tail of the last word down to just
 * above the room noise, plus `post`. A click well after the line (the key that stopped recording) is still cut.
 */
export function trimRange(f32, sr, o = {}) {
  const { ends, pre, post, gap: gapMs, tailDb } = { ...TRIM_DEFAULTS, ...o };
  const win = Math.max(1, Math.round(sr * 0.005)), pk = [];
  for (let i = 0; i < f32.length; i += win) {
    let p = 0;
    const e = Math.min(f32.length, i + win);
    for (let j = i; j < e; j++) { const a = Math.abs(f32[j]); if (a > p) p = a; }
    pk.push(p);
  }
  if (pk.length < 4) return [0, f32.length];
  const sorted = pk.slice().sort((x, y) => x - y), floor = sorted[Math.floor(sorted.length * 0.15)], top = sorted[sorted.length - 1];
  const thr = Math.max(floor * 3, top * 0.03, 0.001);
  let first = -1, last = -1;
  for (let k = 0; k < pk.length; k++) if (pk[k] >= thr) { if (first < 0) first = k; last = k; }
  if (first < 0) return [0, f32.length];
  const need = Math.max(1, Math.round(0.03 / (win / sr)));
  let f2 = first;
  for (let k = first; k < pk.length; k++) {
    let c = 0;
    for (let m = k; m < Math.min(pk.length, k + need); m++) if (pk[m] >= thr) c++;
    if (c >= Math.ceil(need * 0.6)) { f2 = k; break; }
  }
  let l2 = last;
  for (let k = last; k >= 0; k--) {
    let c = 0;
    for (let m = k; m > Math.max(-1, k - need); m--) if (pk[m] >= thr) c++;
    if (c >= Math.ceil(need * 0.6)) { l2 = k; break; }
  }
  // After the last word: its fading tail, and anything that follows within the gap (a final consonant, a soft
  // ending), as long as it is a real sound and not a lone click. At most 1.5 s past the last word.
  const tailThr = Math.max(floor * Math.pow(10, tailDb / 20), top * 0.0015, 0.0002);
  const look = Math.round(0.02 / (win / sr)), gap = Math.round(gapMs / 1000 / (win / sr));
  const maxK = Math.min(pk.length - 1, l2 + Math.round(1.5 / (win / sr)));
  const lasts = (k) => { // a stretch of about 30 ms above the room noise
    let c = 0;
    for (let m = k; m < Math.min(maxK + 1, k + need); m++) if (pk[m] >= tailThr) c++;
    return c >= Math.ceil(need * 0.6);
  };
  for (let moved = true; moved;) {
    for (let k = l2 + 1; k <= maxK; k++) { // the fading tail, short dips allowed
      let on = false;
      for (let m = k; m <= Math.min(maxK, k + look); m++) if (pk[m] >= tailThr) { on = true; break; }
      if (!on) break;
      if (pk[k] >= tailThr) l2 = k;
    }
    moved = false;
    for (let k = Math.min(maxK, l2 + gap); k > l2; k--) if (pk[k] >= thr || lasts(k)) { l2 = k; moved = true; break; }
  }
  const s0 = ends === 'end' ? 0 : Math.max(0, f2 * win - Math.round((pre / 1000) * sr));
  const e0 = ends === 'start' ? f32.length : Math.min(f32.length, (l2 + 1) * win + Math.round((post / 1000) * sr));
  return [s0, e0];
}

/** Cut silence from the start and end (see trimRange). Returns the same array if there is nothing to cut. */
export function autoTrim(f32, sr, o = {}) {
  const [s0, e0] = trimRange(f32, sr, o);
  if (s0 === 0 && e0 === f32.length) return f32;
  const y = f32.slice(s0, e0);
  // A short fade where the start was cut, and a longer one where the end was, so what is left of the tail dies away.
  const n0 = s0 > 0 ? Math.min(Math.round(sr * 0.003), y.length >> 1) : 0;
  for (let i = 0; i < n0; i++) y[i] *= i / n0;
  const fadeMs = { ...TRIM_DEFAULTS, ...o }.fade;
  const n1 = e0 < f32.length ? Math.min(Math.round((sr * fadeMs) / 1000), y.length >> 1) : 0;
  for (let i = 0; i < n1; i++) y[y.length - 1 - i] *= i / n1;
  return y;
}

/**
 * The zero crossing nearest to sample i (where the wave passes through the middle line, so a cut there doesn't
 * click), within ms either way. dir: 1 = only where it rises, -1 = only where it falls, 0 = either.
 * Returns -1 when there is none that close (a very low hum, or dead silence).
 */
export function zeroCross(x, i, sr, dir = 0, ms = 10) {
  const lim = Math.round((sr * ms) / 1000);
  const at = (j) => {
    if (j <= 0 || j >= x.length) return false;
    const up = x[j - 1] < 0 && x[j] >= 0, down = x[j - 1] > 0 && x[j] <= 0;
    return dir > 0 ? up : dir < 0 ? down : up || down;
  };
  for (let d = 0; d <= lim; d++) {
    for (const j of d ? [i - d, i + d] : [i]) {
      if (!at(j)) continue;
      return Math.abs(x[j - 1]) < Math.abs(x[j]) ? j - 1 : j; // the sample nearer the line
    }
  }
  return -1;
}

/** Which way the wave goes through a zero crossing at i: 1 up, -1 down, 0 neither. */
export function crossDir(x, i) {
  const a = x[i - 1] ?? 0, b = x[i] ?? 0, c = x[i + 1] ?? 0;
  return c > a ? 1 : c < a ? -1 : Math.sign(b - a);
}

/** Remove a..b, with 4 ms fades either side of the join (fades = 0: none, for cuts made at zero crossings). */
export function cut(src, a, b, sr, fades = 4) {
  const out = new Float32Array(src.length - (b - a));
  out.set(src.subarray(0, a), 0);
  out.set(src.subarray(b), a);
  const n = Math.min(Math.round((sr * fades) / 1000), a, src.length - b);
  for (let i = 0; i < n; i++) {
    const g = 1 - i / n;
    out[a - 1 - i] *= g;
    out[a + i] *= 1 - g;
  }
  return out;
}

/** Keep only a..b. */
export const keep = (src, a, b, sr, fades = 3) => (fades ? fade(src.slice(a, b), sr, fades) : src.slice(a, b));

/** Replace a..b with silence; the take keeps its length. 4 ms fades into and out of the silence (0: none). */
export function silence(src, a, b, sr, fades = 4) {
  const out = Float32Array.from(src);
  out.fill(0, a, b);
  const n = Math.round((sr * fades) / 1000);
  for (let i = 1; i <= n; i++) {
    const g = i / (n + 1);
    if (a - i >= 0) out[a - i] *= g;
    if (b - 1 + i < out.length) out[b - 1 + i] *= g;
  }
  return out;
}

/**
 * Slide a..b by `delta` samples with everything after it. Right: a gap of silence opens before it.
 * Left: audio right before it is removed (drag it into a pause).
 */
export function shift(src, a, delta, sr) {
  if (delta >= 0) {
    const out = new Float32Array(src.length + delta);
    out.set(src.subarray(0, a), 0);
    out.set(src.subarray(a), a + delta);
    return out;
  }
  const n = Math.min(-delta, a);
  const out = new Float32Array(src.length - n);
  out.set(src.subarray(0, a - n), 0);
  out.set(src.subarray(a), a - n);
  const f = Math.min(Math.round(sr * 0.004), a - n);
  for (let i = 0; i < f; i++) out[a - n - 1 - i] *= i / f;
  return out;
}

export function peak(f32) {
  let p = 0;
  for (let i = 0; i < f32.length; i++) { const a = Math.abs(f32[i]); if (a > p) p = a; }
  return p;
}
