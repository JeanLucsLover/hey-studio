// The fixed mix chain: every mix comes out as EQ, Compressor, De-ess, Reverb, whatever it was saved as.
//   deno test -A tests/mixes_test.js
import { newMix, PRESETS, SLOTS, slotChain } from '../app/js/mixes.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const types = (c) => c.map((m) => m.type).join(',');

Deno.test('presets come out in the fixed order, De-ess and Reverb off unless set', () => {
  for (const p of PRESETS) {
    const m = newMix(p);
    assert(types(m.chain) === SLOTS.join(','), `${p.name}: ${types(m.chain)}`);
    assert(!m.chain[2].on, `${p.name}: De-ess is on`);
  }
  assert(!newMix().chain[3].on, 'a new mod starts with reverb on');
  assert(!newMix(PRESETS[1]).chain[3].on, 'Close and dry has reverb on');
  assert(newMix(PRESETS[2]).chain[3].on, 'Narrator has no reverb');
});

Deno.test('older chains: order fixed, extras dropped, settings and on/off kept', () => {
  const c = slotChain([
    { id: 'r', type: 'reverb', on: false, p: { rvRT: 1.5 } }, { type: 'chorus', p: {} }, { type: 'denoise', p: {} },
    { id: 'c', type: 'comp', p: { cRa: 4 } }, { type: 'comp', p: { cRa: 9 } }, { type: 'deess', p: { freq: 7000 } },
  ]);
  assert(types(c) === SLOTS.join(','), types(c));
  assert(c[1].id === 'c' && c[1].p.cRa === 4, 'the first compressor is kept');
  assert(c[2].on && c[2].p.freq === 7000, 'De-ess kept');
  assert(c[3].id === 'r' && !c[3].on && c[3].p.rvRT === 1.5, 'Reverb kept, still off');
  assert(c[0].on && c[0].p.bands.length === 0, 'a missing EQ is flat and on');
});

Deno.test('a gain in front of the compressor is folded into it', () => {
  const c = slotChain([{ type: 'gain', p: { gain: 3 } }, { type: 'eq', p: {} }, { type: 'comp', p: { cTh: -20, cMk: 1.5 } }]);
  assert(c[1].p.cTh === -23 && c[1].p.cMk === 4.5, JSON.stringify(c[1].p));
  const off = slotChain([{ type: 'gain', on: false, p: { gain: 3 } }, { type: 'comp', p: { cTh: -20 } }]);
  assert(off[1].p.cTh === -20, 'a switched-off gain changes nothing');
});
