// Game fit: a take is brought to the original line's loudness, except one that's next to silent, which stays quiet.
//   deno test -A tests/gamefit_test.js
import { lufsOf, NEAR_SILENT_LUFS, peakDb, renderMix } from '../app/js/mixer.js';
import { newMix } from '../app/js/mixes.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const SR = 48000;
const tone = (amp, secs = 2) => Float32Array.from({ length: SR * secs }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / SR));
let seed = 1;
const noise = (amp, secs = 2) => Float32Array.from({ length: SR * secs }, () => {
  seed = (seed * 16807) % 2147483647;
  return amp * (seed / 1073741823.5 - 1);
});
const dry = () => ({ ...newMix(), chain: [] }); // Game fit alone

Deno.test('a take of room tone is not lifted to speech level', async () => {
  const orig = tone(0.3), room = noise(0.0003); // about -75 LUFS
  assert(lufsOf(room) < NEAR_SILENT_LUFS, 'the test noise is not quiet enough: ' + lufsOf(room));
  const r = await renderMix(room, orig, dry());
  assert(r.gain === 0, 'gain was ' + r.gain);
  assert(peakDb(r.y) < -60, 'room tone came out at peak ' + peakDb(r.y).toFixed(1) + ' dB');
});

Deno.test('a quiet but real take still reaches the original loudness', async () => {
  const orig = tone(0.3), quiet = tone(0.01); // about 30 dB quieter
  const r = await renderMix(quiet, orig, dry());
  assert(Math.abs(r.lufs - r.target) < 1, `came out at ${r.lufs.toFixed(1)} LUFS, target ${r.target.toFixed(1)}`);
});

Deno.test('digital silence stays silent', async () => {
  const r = await renderMix(new Float32Array(SR * 2), tone(0.3), dry());
  assert(r.y.every((v) => v === 0) && Number.isFinite(r.gain), 'silence changed');
});
