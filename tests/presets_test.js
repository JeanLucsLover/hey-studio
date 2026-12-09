// Every stage's presets: complete, in range, and recognised as themselves.
//   deno test -A tests/presets_test.js
import { cleanParams, FIT, presetIndex, presetValues, TYPES } from '../app/js/plugins.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };

Deno.test('each stage has presets, each one in range and recognised', () => {
  for (const T of [...Object.values(TYPES), FIT]) {
    assert(T.presets?.length >= 3, `${T.label}: too few presets`);
    T.presets.forEach((pr, i) => {
      const v = presetValues(T, pr);
      if (!T.clean) assert(JSON.stringify(cleanParams(T.params, v)) === JSON.stringify(v), `${T.label} ${pr.name}: out of range`);
      assert(presetIndex(T, v) === i, `${T.label} ${pr.name}: not recognised (or the same as another)`);
    });
  }
});

Deno.test('changed settings are custom', () => {
  const v = presetValues(TYPES.reverb, TYPES.reverb.presets[0]);
  assert(presetIndex(TYPES.reverb, { ...v, rvRT: v.rvRT + 0.05 }) === -1, 'still a preset');
});
