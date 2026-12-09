// Auto-trim: keeps the quiet end of a line (the fading tail, a final "t") and still cuts silence and a late click.
//   deno test -A tests/trim_test.js
import { autoTrim, TRIM_DEFAULTS, trimRange } from '../app/js/edit.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const SR = 48000;

// 0.5 s room noise, 1 s "voice", its tail dying away, a final "t" 100 ms later, a key click 0.8 s after that, 0.5 s room.
function take() {
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const n = Math.round(SR * 4), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.001 * rnd();
  const v0 = SR * 0.5, v1 = SR * 1.5;
  for (let i = v0; i < v1; i++) x[i] += 0.5 * Math.sin((2 * Math.PI * 180 * i) / SR);
  const tailEnd = v1 + Math.round(SR * 0.5);
  for (let i = v1; i < tailEnd; i++) x[i] += 0.5 * Math.exp(-(i - v1) / (SR * 0.08)) * Math.sin((2 * Math.PI * 180 * i) / SR);
  const t0 = tailEnd + Math.round(SR * 0.1), t1 = t0 + Math.round(SR * 0.01);
  for (let i = t0; i < t1; i++) x[i] += 0.1 * rnd();
  const c0 = t1 + Math.round(SR * 0.8);
  for (let i = c0; i < c0 + 150; i++) x[i] += 0.3 * rnd();
  return { x, v0, v1, t1, c0, n };
}

Deno.test('keeps the tail and a final consonant, cuts the room and a late click', () => {
  const { x, v0, v1, t1, c0 } = take();
  const [s, e] = trimRange(x, SR);
  assert(s > v0 - SR * 0.1 && s <= v0, `start ${s / SR}`);
  // the tail is still 30 dB down 0.55 s after the voice stops (well into it): that must be kept
  assert(e >= v1 + SR * 0.4, `cut into the tail at ${(e - v1) / SR} s`);
  assert(e >= t1, `cut the final "t" (end ${e / SR}, t ends ${t1 / SR})`);
  assert(e < c0, `kept the click at ${c0 / SR} (end ${e / SR})`);
});

Deno.test('the settings change what is cut', () => {
  const { x, v0, n } = take();
  const [s1, e1] = trimRange(x, SR, { ends: 'start' });
  assert(s1 > 0 && e1 === n, 'start only');
  const [s2, e2] = trimRange(x, SR, { ends: 'end' });
  assert(s2 === 0 && e2 < n, 'end only');
  const [s3] = trimRange(x, SR, { pre: 200 });
  assert(Math.abs(trimRange(x, SR)[0] - s3 - SR * 0.15) < 2, 'pre');
  const [, e4] = trimRange(x, SR, { post: 400 });
  assert(Math.abs(e4 - trimRange(x, SR)[1] - SR * 0.28) < 2, 'post');
  const [, e5] = trimRange(x, SR, { gap: 50 });
  assert(e5 < trimRange(x, SR)[1] - SR * 0.05, 'a short gap leaves the "t" out');
  assert(trimRange(x, SR, { tailDb: 25 })[1] < trimRange(x, SR, { tailDb: 4 })[1], 'tailDb');
  assert(s3 < v0, 'pre keeps more before');
  const y = autoTrim(x, SR, { fade: 100 });
  assert(Math.abs(y[y.length - 1]) < 1e-6 && y.length === trimRange(x, SR)[1] - trimRange(x, SR)[0], 'fade');
  assert(Object.isFrozen(TRIM_DEFAULTS), 'defaults can be changed by accident');
});
