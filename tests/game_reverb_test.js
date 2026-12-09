// "Match the original line": each line gets its original's reverb, dry lines none, other mixes untouched.
//   deno test -A tests/game_reverb_test.js
import { gameRule, mixForLine, RULES } from '../app/js/game-reverb.js';
import { defaultsFor, presetValues, TYPES } from '../app/js/plugins.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const reverb = (p = {}, on = true) => ({ id: 'r', type: 'reverb', on, p: { ...defaultsFor('reverb'), ...p } });
const mixOf = (...chain) => ({ chain, fit: {} });

Deno.test('every rule names a Reverb preset', () => {
  for (const r of RULES) assert(TYPES.reverb.presets.some((p) => p.name === r.preset), `no preset "${r.preset}"`);
});

Deno.test('lines get their own reverb, or none', () => {
  const navi = { id: 'Dm_Kokiri_0030--Dm_Kokiri_0030_Text_011_b', who: 'Navi', kind: 'cutscene' };
  const dry = { id: 'Dm_Awake_Fire--Dm_Awake_Fire_Text_003_b', who: 'Navi', kind: 'cutscene' };
  const call = { id: 'NV_USen_Custom_Navi_Angry00', who: 'Navi', kind: 'callout' };
  const phantom = { id: 'Dm_ForestTemple_BossOut--Dm_ForestTemple_BossOut_Text_009_b', who: 'Ganondorf', kind: 'cutscene' };
  const saria = { id: 'Dm_Awake_Forest--Dm_Awake_Forest_Text_000_b', who: 'Saria', kind: 'cutscene' };
  assert(gameRule(navi).preset === 'Navi (cutscenes)', 'navi cutscene');
  assert(gameRule(dry) === null, 'a dry navi line');
  assert(gameRule(call).preset === 'Navi (call-outs)', 'navi call-out');
  assert(gameRule(phantom).preset === "Phantom Ganon's voice", 'phantom');
  assert(gameRule(saria) === null, 'saria is dry');

  const m = mixOf({ id: 'e', type: 'eq', on: true, p: {} }, reverb({ rvMatch: 1, rvRT: 3 }));
  const want = presetValues(TYPES.reverb, TYPES.reverb.presets.find((p) => p.name === 'Navi (call-outs)'));
  const got = mixForLine(m, call).chain[1];
  assert(got.on && JSON.stringify(got.p) === JSON.stringify(want), 'call-out preset applied');
  assert(mixForLine(m, saria).chain[1].on === false, 'a dry line: reverb off');
  assert(mixForLine(m, call).chain[0] === m.chain[0], 'other stages untouched');
  assert(m.chain[1].p.rvMatch === 1 && m.chain[1].p.rvRT === 3, 'the mix itself is not changed');
  const plain = mixOf(reverb({ rvRT: 3 }));
  assert(mixForLine(plain, call) === plain, 'no match: same mix');
  const off = mixOf(reverb({ rvMatch: 1 }, false));
  assert(mixForLine(off, call) === off, 'reverb switched off stays off');
});
