// "Match the original line": which of the Reverb stage's game presets each line's original has, measured on the
// game's own lines (how fast each syllable dies away, matched to this app's reverb). Lines not listed are dry in the
// game. Line ids and speakers only, no game data.
import { presetValues, TYPES } from './plugins.js';

const scene = (ev, ...labels) => labels.map((l) => `${ev}--${ev}_Text_${l}`);

/** In order: the first rule a line fits wins. */
export const RULES = [
  {
    preset: 'Navi (cutscenes)', who: 'Navi', kind: 'cutscene',
    // the few cutscene lines that are dry in the game (the sages waking)
    except: [...scene('Dm_Awake_Fire', '003_b'), ...scene('Dm_Awake_Forest', '008_b', '014_b'), ...scene('Dm_Awake_Shadow', '010_b')],
    about: "Navi's cutscene lines, except four dry ones as the sages wake",
  },
  { preset: 'Navi (call-outs)', who: 'Navi', kind: 'callout', about: 'Navi\'s in-game call-outs ("Hey!", "Listen!")' },
  {
    preset: 'Zelda in the crystal',
    ids: [...scene('Dm_InsideGanonCastle_BossIn', '003_b', '004_b', '008_b', '009_b', '026_b', '027_b'),
      ...scene('Dm_TimeTemple_0135', '007_b', '010_b', '013_b', '014_b', '015_b')],
    about: 'Zelda trapped in the crystal (Ganon\'s Castle, the Temple of Time)',
  },
  { preset: 'Zelda, Temple of Time', ids: scene('Dm_TimeTemple_0120', '000_b', '001_b', '002_b'), about: 'Zelda telling her story in the Temple of Time' },
  { preset: "Phantom Ganon's voice", ids: scene('Dm_ForestTemple_BossOut', '007_b', '009_b', '010_b', '011_b'), about: 'Ganondorf speaking from above after the Forest Temple boss' },
  { preset: 'Ganondorf, sealed away', ids: scene('Dm_SageRoom_0020', '008_b', '009_b', '011_c', '011_d'), about: 'Ganondorf\'s "Curse you..." as the sages seal him' },
];

const byId = new Map();
for (const r of RULES) for (const id of r.ids ?? []) byId.set(id, r);

/** The rule (and so the preset) for a line's original, or null if it is dry in the game. */
export function gameRule(line) {
  const r = byId.get(line.id);
  if (r) return r;
  return RULES.find((r) => r.who === line.who && r.kind === line.kind && !r.except?.includes(line.id)) ?? null;
}

const presetOf = (name) => TYPES.reverb.presets.find((p) => p.name === name);

/**
 * The mix as it applies to one line: a Reverb stage set to match the original gets that line's game reverb, or is
 * switched off if the original is dry. Any other mix comes back unchanged.
 */
export function mixForLine(mix, line) {
  if (!mix.chain.some((m) => m.type === 'reverb' && m.on && m.p.rvMatch)) return mix;
  const r = line && gameRule(line);
  return {
    ...mix,
    chain: mix.chain.map((m) => {
      if (m.type !== 'reverb' || !m.p.rvMatch) return m;
      return r ? { ...m, p: presetValues(TYPES.reverb, presetOf(r.preset)) } : { ...m, on: false };
    }),
  };
}
