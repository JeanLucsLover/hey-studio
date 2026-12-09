// Editing takes: zero crossings, silence that keeps the length, cuts that join smoothly.
//   deno test -A tests/edit_test.js
import { crossDir, cut, silence, zeroCross } from '../app/js/edit.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const SR = 48000;
const sine = (n, f = 220, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / SR));

Deno.test('zeroCross finds the nearest crossing, and only a rising one when asked', () => {
  const x = sine(SR); // 220 Hz: a crossing every ~109 samples, rising every ~218
  const i = 1000, z = zeroCross(x, i, SR);
  assert(z >= 0 && Math.abs(z - i) <= 110, `crossing at ${z}`);
  assert(Math.abs(x[z]) < 0.01, `not near the middle: ${x[z]}`);
  const up = zeroCross(x, i, SR, 1);
  assert(crossDir(x, up) === 1, 'not rising');
  assert(zeroCross(new Float32Array(SR).fill(0.3), 500, SR) === -1, 'found a crossing in DC');
});

Deno.test('silence keeps the length, zeroes the part and fades into it', () => {
  const x = sine(SR), y = silence(x, 10000, 20000, SR);
  assert(y.length === x.length, 'length changed');
  assert(y.subarray(10000, 20000).every((v) => v === 0), 'not silent');
  assert(Math.abs(y[9999]) < Math.abs(x[9999]) || x[9999] === 0, 'no fade before');
  assert(y[5000] === x[5000] && y[30000] === x[30000], 'touched the rest');
  assert(x[15000] !== 0, 'changed the input');
  const z = silence(x, 10000, 20000, SR, 0);
  assert(z[9999] === x[9999] && z[20000] === x[20000], 'fades when told none');
});

Deno.test('a cut between two rising crossings joins without a jump', () => {
  const x = sine(SR, 150);
  const a = zeroCross(x, 12000, SR), b = zeroCross(x, 30000, SR, crossDir(x, a));
  const y = cut(x, a, b, SR, 0);
  assert(y.length === x.length - (b - a), 'length');
  const jump = Math.abs(y[a] - y[a - 1]), step = Math.max(...Array.from({ length: 400 }, (_, k) => Math.abs(x[k + 1] - x[k])));
  assert(jump <= step * 1.5, `jump ${jump} vs normal step ${step}`);
});
