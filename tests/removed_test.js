// De-ess Listen: what the de-esser takes out, plus what it leaves, is what went in.
//   deno test -A tests/removed_test.js
import { renderRemoved } from '../app/js/mixer.js';
import { TYPES } from '../app/js/plugins.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const SR = 48000;

Deno.test('the removed part and the de-essed sound add up to the input', async () => {
  const n = SR, x = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / SR) + 0.3 * Math.sin((2 * Math.PI * 7000 * i) / SR));
  const p = { freq: 6000, thr: -40, range: 12 };
  const mix = { chain: [{ id: 'd', type: 'deess', on: true, p }], fit: { fadeIn: 0, fadeOut: 0 } };
  const r = await renderRemoved(x, new Float32Array(n), mix, 'd', 0);
  const { y } = TYPES.deess.process(x, p);
  let err = 0, energy = 0;
  for (let i = 0; i < n; i++) { err = Math.max(err, Math.abs(r[i] + y[i] - x[i])); energy += r[i] * r[i]; }
  assert(err < 1e-6, `does not add up: ${err}`);
  assert(energy > 1, 'took nothing out of a loud "s"');
  const loud = await renderRemoved(x, new Float32Array(n), mix, 'd', 6);
  assert(Math.abs(loud[1234] / r[1234] - 2) < 0.01, 'not at the mix level');
});
